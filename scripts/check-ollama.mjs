// Real local inference plus submission -> saved draft -> approval API checks.
// Uses fictional data and a separate, temporary server; never sends email.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {retrieve,normalize,knowledge} from '../triage.mjs';

assert.equal(retrieve({subject:'Charged twice',message:'Two card charges'},knowledge)[0].id,'KB-104');
assert.equal(retrieve({subject:'Hello',message:'xyz'},knowledge).length,0);
const base={category:'General',priority:'Normal',sentiment:'Neutral',confidence:0.5,summary:'Question',reply:'A human will review this.',sourceIds:['FAKE-ID']};
assert.deepEqual(normalize(base,knowledge).sources,[]);
assert.throws(()=>normalize({...base,reply:''},knowledge));

const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,PORT:'0',N8N_WEBHOOK_URL:''},stdio:['ignore','pipe','inherit']});
const exited=once(child,'exit');
try {
  const address=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Temporary server did not start')),10000);
    child.on('error',error=>{clearTimeout(timer);reject(error)});
    child.on('exit',()=>{clearTimeout(timer);reject(new Error('Temporary server exited'))});
    child.stdout.on('data',chunk=>{const match=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0])}});
  });
  const result=await fetch(address+'/api/triage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Demo Reviewer',subject:'Reset password email missing',message:'I cannot sign in. My password reset email never arrives. What should I do?'}),signal:AbortSignal.timeout(190000)});
  const data=await result.json();
  assert.equal(result.status,200,JSON.stringify(data));
  assert.equal(data.mode,'ollama');
  assert.equal(data.category,'Account access','Password reset requests should be categorized as Account access');
  assert.ok(data.ticket.id && data.reply);
  assert.ok(data.sources.every(source=>knowledge.some(doc=>doc.id===source.id)));
  const id=data.ticket.id;
  const saved=await fetch(`${address}/api/tickets/${id}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({reply:'Human reviewed draft.',status:'approved'})});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).status,'approved');
  const list=await fetch(address+'/api/tickets').then(r=>r.json());
  assert.equal(list.find(t=>t.id===id).reply,'Human reviewed draft.');
  const invalid=await fetch(address+'/api/triage',{method:'POST',headers:{'content-type':'application/json'},body:'{"subject":"Missing message"}'});
  assert.equal(invalid.status,400);
  const malformed=await fetch(address+'/api/triage',{method:'POST',body:'{broken'});
  assert.equal(malformed.status,400);
  console.log(JSON.stringify({model:data.model,category:data.category,priority:data.priority,sources:data.sources.map(s=>s.id),reply:data.reply},null,2));
  console.log('Passed: real Ollama inference, retrieved-source filtering, ticket save/approval, invalid-input handling.');
} finally {child.kill('SIGTERM');await exited;}
