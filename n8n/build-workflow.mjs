// Keep the importable workflow aligned with the app's prompt, schema and retrieval.
import fs from 'node:fs';
import {knowledge,schema,systemPrompt,retrieve,normalize} from '../triage.mjs';

const config = {name:'Configure Ollama',id:'configure-ollama',type:'n8n-nodes-base.code',typeVersion:2,position:[420,300],
  parameters:{jsCode:`// Native n8n on your Mac: http://127.0.0.1:11434
// n8n in Docker Desktop on Mac: http://host.docker.internal:11434
return [{json:{...$input.first().json,ollamaBaseUrl:'http://127.0.0.1:11434',model:'llama3.2:latest'}}];`}};
const prep = `const raw = $input.first().json;
const input = raw.body ?? raw;
if (typeof input.subject !== 'string' || !input.subject.trim() || typeof input.message !== 'string' || !input.message.trim() || input.subject.length > 300 || input.message.length > 10000) throw new Error('Provide a valid subject and message');
const knowledge = ${JSON.stringify(knowledge)};
const retrieve = ${retrieve.toString()};
const context = retrieve(input,knowledge);
return [{json:{context,ollamaBaseUrl:raw.ollamaBaseUrl,request:{model:raw.model,stream:false,format:${JSON.stringify(schema)},options:{temperature:0,num_predict:600},messages:[
{role:'system',content:${JSON.stringify(systemPrompt)}},
{role:'user',content:JSON.stringify({customer:{name:input.name||'Customer',subject:input.subject,message:input.message},helpCenterContext:context})}
]}}}];`;
const validate = `const response = $input.first().json;
const original = $('Retrieve help center context').first().json;
const schema = ${JSON.stringify(schema)};
const normalize = ${normalize.toString()};
if(typeof response.message?.content !== 'string') throw new Error('Ollama returned no draft');
return [{json:{...normalize(JSON.parse(response.message.content),original.context),mode:'n8n-ollama',model:original.request.model}}];`;
const node = (name,type,parameters,x) => ({name,id:name.toLowerCase().replaceAll(' ','-'),type:`n8n-nodes-base.${type}`,typeVersion:type==='httpRequest'?4.2:type==='webhook'?2:type==='respondToWebhook'?1.1:2,position:[x,300],parameters});
const nodes = [
  {...node('Receive support message','webhook',{httpMethod:'POST',path:'support-triage',responseMode:'usingRespondToWebhook',options:{}},200),webhookId:'support-triage'},
  config,
  node('Retrieve help center context','code',{jsCode:prep},640),
  node('Classify and draft with Ollama','httpRequest',{method:'POST',url:"={{ $json.ollamaBaseUrl + '/api/chat' }}",sendBody:true,specifyBody:'json',jsonBody:'={{ $json.request }}',options:{timeout:180000}},860),
  node('Validate AI output','code',{jsCode:validate},1080),
  node('Return triage result','respondToWebhook',{respondWith:'json',responseBody:'={{ $json }}',options:{responseCode:200}},1300)
];
const connections = Object.fromEntries(nodes.slice(0,-1).map((n,i)=>[n.name,{main:[[{node:nodes[i+1].name,type:'main',index:0}]]}]));
fs.writeFileSync(new URL('./support-triage-workflow.json',import.meta.url),JSON.stringify({name:'Relay — Local Ollama Support Triage',nodes,connections,active:false,settings:{executionOrder:'v1'},tags:[]},null,2)+'\n');
