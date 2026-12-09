import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { triageWithOllama, normalize, knowledge, retrieve } from './triage.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(root,'.env');
if(fs.existsSync(envFile)) process.loadEnvFile(envFile);
const port = Number(process.env.PORT || 3000);
const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml' };
const tickets = [
  { id:'T-2048', name:'Maya Chen', email:'maya.chen@example.com', subject:'I can’t get into my account', message:'I have tried resetting my password twice but the email never arrives. I need to access my order today. Can you help?', received:'2 min ago', status:'needs-review', sentiment:'Frustrated', category:'Account access', priority:'High', confidence:0.94, reply:'Hi Maya,\n\nI’m sorry the reset email hasn’t arrived. Please check your spam folder and make sure you’re entering the email address linked to your account. Password reset links expire after 30 minutes, so request a fresh one from the sign-in page.\n\nIf it still doesn’t arrive, reply here and we’ll help you regain access so you can check your order.', sources:['KB-101'] },
  { id:'T-2047', name:'Jordan Lee', email:'jordan.lee@example.com', subject:'Where is my order?', message:'My order #A-48291 shipped yesterday but tracking still says label created. Is it lost?', received:'18 min ago', status:'needs-review', sentiment:'Concerned', category:'Shipping', priority:'Normal', confidence:0.87, reply:'Hi Jordan,\n\nThanks for reaching out. Tracking can take up to 24 hours to update after dispatch. Please check Orders in your account for the latest status. If it has not updated after 24 hours, reply with your order number and we’ll investigate.', sources:['KB-102'] },
  { id:'T-2046', name:'Priya Nair', email:'priya.nair@example.com', subject:'Refund hasn’t shown up', message:'My return was delivered last week and I still haven’t received my money back. This is really disappointing.', received:'42 min ago', status:'needs-review', sentiment:'Upset', category:'Refund', priority:'High', confidence:0.91, reply:'Hi Priya,\n\nI’m sorry for the wait. Refunds are issued after a returned item is received and inspected, and banks may take 5 to 10 business days to post them. Could you share your order number so we can check the return status?', sources:['KB-103'] },
  { id:'T-2045', name:'Alex Morgan', email:'alex.morgan@example.com', subject:'Update the card on my account', message:'My old card expired. Where can I add my new payment method?', received:'1 hr ago', status:'approved', sentiment:'Neutral', category:'Billing', priority:'Low', confidence:0.98, reply:'Hi Alex,\n\nYou can update your payment method under Settings → Billing. The new card will apply to future charges. Please don’t send full card details by email.', sources:['KB-104'] },
  { id:'T-2044', name:'Sam Rivera', email:'sam.rivera@example.com', subject:'Please cancel my plan', message:'I want to cancel my subscription before it renews next week. I can’t find the option.', received:'2 hr ago', status:'needs-review', sentiment:'Neutral', category:'Subscription', priority:'Normal', confidence:0.96, reply:'Hi Sam,\n\nYou can cancel from Settings → Plan → Cancel plan. Your access stays active until the end of your current billing period. If you can’t access your account, reply with your account email and we can help.', sources:['KB-105'] },
  { id:'T-2043', name:'Taylor Brooks', email:'taylor.brooks@example.com', subject:'Charged twice this month', message:'I see two charges on my statement for the same subscription. Please fix this as soon as possible.', received:'3 hr ago', status:'escalated', sentiment:'Angry', category:'Billing dispute', priority:'Urgent', confidence:0.89, reply:'Hi Taylor,\n\nI’m sorry about the duplicate charge. I’ve flagged this for our billing team to investigate. For your security, please don’t send full card details. If you can share the invoice IDs shown in your account, we’ll look into it right away.', sources:['KB-104'] }
];

function send(res, code, data, headers={}) { res.writeHead(code, {'content-type':'application/json; charset=utf-8', ...headers}); res.end(JSON.stringify(data)); }
async function body(req) {
  let s='';
  for await (const chunk of req) { s+=chunk; if(Buffer.byteLength(s)>32768) throw Object.assign(new Error('Message too large'),{status:413}); }
  try { return s ? JSON.parse(s) : {}; } catch { throw Object.assign(new Error('Invalid JSON body'),{status:400}); }
}
const server = http.createServer(async (req,res) => {
  try {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/tickets' && req.method === 'GET') return send(res,200,tickets);
  if (url.pathname.startsWith('/api/tickets/') && req.method === 'PATCH') {
    const id=url.pathname.split('/').pop(), ticket=tickets.find(t=>t.id===id); if(!ticket) return send(res,404,{error:'Ticket not found'});
    const changes=await body(req);
    if(typeof changes.reply==='string') ticket.reply=changes.reply.slice(0,12000);
    if(['needs-review','approved','escalated'].includes(changes.status)) ticket.status=changes.status;
    return send(res,200,ticket);
  }
  if (url.pathname === '/api/triage' && req.method === 'POST') {
    const raw=await body(req);
    if(!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.message!=='string' || !raw.message.trim() ||
       typeof raw.subject!=='string' || !raw.subject.trim() || raw.message.length>10000 || raw.subject.length>300 ||
       (raw.name!==undefined && (typeof raw.name!=='string' || raw.name.length>100))) {
      return send(res,400,{error:'Provide a subject (1–300 characters), a message (1–10,000 characters), and an optional name (up to 100 characters).'});
    }
    const input={name:raw.name?.trim()||'Customer',subject:raw.subject.trim(),message:raw.message.trim()};
    let result;
    if (process.env.N8N_WEBHOOK_URL) {
      const response=await fetch(process.env.N8N_WEBHOOK_URL,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(200000)});
      if(!response.ok) throw new Error(`n8n returned HTTP ${response.status}`);
      const data=await response.json();
      result={...normalize({...data,sourceIds:(data.sources||[]).map(source=>source.id)},retrieve(input,knowledge)),mode:'n8n-ollama'};
    } else {
      result=await triageWithOllama(input);
    }
    const ticket={...input,...result,id:`T-${randomUUID().slice(0,8)}`,email:'',received:'Just now'};
    tickets.unshift(ticket);
    return send(res,200,{...result,ticket});
  }
  if (url.pathname.startsWith('/api/')) return send(res,404,{error:'Not found'});
  const requested=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1));
  const file=path.resolve(root,'public',requested);
  if(!file.startsWith(path.resolve(root,'public')+path.sep)) return send(res,403,{error:'Forbidden'});
  fs.readFile(file,(error,content)=>{if(error){res.writeHead(404);return res.end('Not found');}res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(content);});
  } catch(error) { send(res,error.status||502,{error:error.message||'Could not process request'}); }
});
server.listen(port,'127.0.0.1',()=>console.log(`Support Inbox running at http://127.0.0.1:${server.address().port}`));
