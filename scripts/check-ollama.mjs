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

const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,PORT:'0',TICKET_DB:':memory:',NODE_ENV:'test',N8N_WEBHOOK_URL:''},stdio:['ignore','pipe','inherit']});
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
  async function mutate(method, suffix, payload, expected = 200) {
    const response = await fetch(address+'/api/tickets/'+id+suffix,{
      method,headers:{'content-type':'application/json'},body:JSON.stringify(payload)
    });
    const result = await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    return result;
  }
  const waiting = await mutate('PATCH','',{status:'waiting',version:data.ticket.version});
  assert.equal(waiting.status,'waiting');
  await mutate('PATCH','',{reply:'Stale draft',version:data.ticket.version},409);
  const regenerated = await mutate('POST','/regenerate',{version:waiting.version});
  assert.equal(regenerated.id,id);
  assert.equal(regenerated.status,'waiting');
  assert.ok(regenerated.reply);
  const saved=await fetch(`${address}/api/tickets/${id}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({reply:'Human reviewed draft.',status:'approved'})});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).status,'approved');
  const list=await fetch(address+'/api/tickets').then(r=>r.json());
  assert.equal(list.find(t=>t.id===id).reply,'Human reviewed draft.');
  await mutate('PATCH','',{reply:'Changed after approval'},409);
  assert.equal((await mutate('PATCH','',{status:'needs-review'})).status,'needs-review');
  const invalid=await fetch(address+'/api/triage',{method:'POST',headers:{'content-type':'application/json'},body:'{"subject":"Missing message"}'});
  assert.equal(invalid.status,400);
  const malformed=await fetch(address+'/api/triage',{method:'POST',headers:{'content-type':'application/json'},body:'{broken'});
  assert.equal(malformed.status,400);
  console.log(JSON.stringify({model:data.model,category:data.category,priority:data.priority,sources:data.sources.map(s=>s.id),reply:data.reply},null,2));
  console.log('Passed: real Ollama inference, retrieved-source filtering, ticket save/approval, invalid-input handling.');
} finally {child.kill('SIGTERM');await exited;}
