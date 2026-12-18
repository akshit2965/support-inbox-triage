import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { triageWithOllama, normalize, knowledge, retrieve } from './triage.mjs';
import { openStore } from './ticket-store.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
if (fs.existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const production = process.env.NODE_ENV === 'production';
const password = process.env.INBOX_PASSWORD;
if (production && (!password || password.length < 16)) throw new Error('Set INBOX_PASSWORD to at least 16 characters for production.');
const hash = value => createHash('sha256').update(value).digest();
const credential = password && hash('Basic ' + Buffer.from('reviewer:' + password).toString('base64'));
const filename = process.env.TICKET_DB || path.join(root, 'var', production ? 'inbox.sqlite' : 'demo.sqlite');
const store = openStore(filename, !production);
const types = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript'};
const error = (status, message) => Object.assign(new Error(message), {status});
const allowedHosts = new Set(['localhost','127.0.0.1',process.env.INBOX_HOSTNAME].filter(Boolean));
const statuses = ['needs-review', 'waiting', 'approved', 'escalated'];

function send(res, status, value, type = 'application/json') {
  res.writeHead(status, {'Content-Type': type + '; charset=utf-8'});
  res.end(type === 'application/json' ? JSON.stringify(value) : value);
}

async function readBody(req) {
  const buffers = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 65536) throw error(413, 'Message too large.');
    buffers.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(buffers).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw error(400, 'Expected a JSON object.');
}

function customerInput(raw) {
  const fields = {};
  for (const [key, max] of Object.entries({name:100, subject:300, message:10000})) {
    const value = raw[key] ?? (key === 'name' ? 'Customer' : '');
    if (typeof value !== 'string' || value.length > max || (key !== 'name' && !value.trim())) {
      throw error(400, 'Check the customer name, subject and message.');
    }
    fields[key] = value.trim() || 'Customer';
  }
  return fields;
}

let activeDrafts = 0;
async function draft(input) {
  if (activeDrafts >= 3) throw error(429, 'The model is busy. Try again shortly.');
  activeDrafts++;
  try {
    if (!process.env.N8N_WEBHOOK_URL) return await triageWithOllama(input);
    const response = await fetch(process.env.N8N_WEBHOOK_URL, {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(input),
      signal:AbortSignal.timeout(200000)
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    return {...normalize({...data, sourceIds:data.sources.map(s => s.id)}, retrieve(input,knowledge)), mode:'n8n-ollama'};
  } catch {
    throw error(502, 'Drafting failed. Check the configured Ollama or n8n service and try again.');
  } finally { activeDrafts--; }
}

function validateEdit(ticket, edits) {
  const status = edits.status ?? ticket.status;
  if (!statuses.includes(status)) throw error(400, 'Unknown ticket status.');
  if (ticket.status === 'approved' && (status !== 'needs-review' || 'reply' in edits)) {
    throw error(409, 'Reopen the resolved conversation before editing.');
  }
  if ('reply' in edits && (typeof edits.reply !== 'string' || edits.reply.length > 12000)) {
    throw error(400, 'The reply must be at most 12,000 characters.');
  }
  const reply = edits.reply ?? ticket.reply;
  if (status === 'approved' && !reply.trim()) throw error(400, 'Write a reply before approving.');
  return {...ticket, status, reply};
}

const server = http.createServer(async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
  try {
    const host = (req.headers.host || '').toLowerCase().split(':')[0];
    if (!allowedHosts.has(host)) throw error(403,'Unknown host.');
    if (credential && !timingSafeEqual(credential, hash(req.headers.authorization || ''))) {
      res.setHeader('WWW-Authenticate','Basic realm="Relay inbox", charset="UTF-8"');
      return send(res,401,{error:'Reviewer sign-in required.'});
    }
    if (!['GET','HEAD'].includes(req.method)) {
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw error(403,'Origin denied.');
      if (req.headers['sec-fetch-site'] === 'cross-site') throw error(403,'Origin denied.');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw error(415,'Expected application/json.');
    }
    const {pathname} = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/api/tickets') return send(res,200,store.list());
    if (pathname === '/api/triage' && req.method === 'POST') {
      const raw = await readBody(req);
      const input = customerInput(raw);
      const key = raw.requestId ?? randomUUID();
      if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(key)) throw error(400,'Invalid request ID.');
      let ticket = store.byRequest(key);
      if (!ticket) {
        const result = await draft(input);
        ticket = store.insert({...input,...result,id:'T-'+randomUUID(),createdAt:new Date().toISOString(),email:''},key);
      }
      if (Object.keys(input).some(k => ticket[k] !== input[k])) throw error(409,'Request already used.');
      return send(res,200,{...ticket,ticket});
    }
    const match = pathname.match(/^\/api\/tickets\/([\w-]+)(\/regenerate)?$/);
    if (match && ((match[2] && req.method === 'POST') || (!match[2] && req.method === 'PATCH'))) {
      const edits = await readBody(req);
      const ticket = store.get(match[1]);
      if (!ticket) throw error(404,'Conversation not found.');
      if (edits.version !== undefined && edits.version !== ticket.version) throw error(409,'This ticket changed. Reload it before saving.');
      let next;
      if (match[2]) {
        if (ticket.status === 'approved') throw error(409,'Reopen the conversation before drafting.');
        next = {...ticket,...await draft(customerInput(ticket)),status:ticket.status};
      } else {
        next = validateEdit(ticket, edits);
      }
      return send(res,200,store.update(next,ticket.version));
    }
    if (['GET','HEAD'].includes(req.method)) {
      const article = knowledge.find(item => pathname === '/knowledge/'+item.id);
      if (article) return send(res,200,article.title+'\n\n'+article.text,'text/plain');
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      const mime = types[path.extname(name)];
      if (mime && /^[\w.-]+$/.test(name)) {
        try { return send(res,200,await fs.promises.readFile(path.join(root,'public',name)),mime); }
        catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      }
    }
    throw error(404,'Not found.');
  } catch (cause) {
    if (!cause.status) console.error('Request failed:',cause.code || cause.name);
    send(res,cause.status || 500,{error:cause.status ? cause.message : 'Could not complete the request.'});
  }
});
server.listen(Number(process.env.PORT || 3000),'127.0.0.1',()=>console.log('Support Inbox running at http://127.0.0.1:'+server.address().port));
