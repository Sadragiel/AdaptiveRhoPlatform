import test from 'node:test';
import assert from 'node:assert/strict';
import {createFinalizerCallerV2} from '../lib/scientific-finalizer-caller-v2.js';
import {encodeFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
function fixture(){
 const hash='sha256:'+'a'.repeat(64),id='v2-caller';
 const arn=(n:string)=>`arn:aws:lambda:us-east-1:000000000000:function:${n}:1`;
 const host:any={account:'000000000000',campaignId:id,configurationHash:hash,
 executionArn:'arn:aws:states:us-east-1:000000000000:execution:workflow:run',campaignDeadline:1000,
 envelope:{stopGraceSeconds:30,overheadMicroUsd:50000,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:600}]))},
 plan:{functionArn:arn('validator'),codeHash:hash,scopeHash:hash,memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,
 rateId:'synthetic-test-only',rateValidUntil:1100,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
 finalizer:{functionArn:arn('finalizer'),memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
 workerWindowSeconds:690,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}}};
 const request:any={schema_version:'2.0.0',stage:'generation',mode:'initial',executionArn:host.executionArn,validatorDeadline:190,deadline:220,
 body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:hash,dependencies:[],task_token:'test-only'}),
 proposed:{stage:'generation',experiment_id:id,configuration_hash:hash,key:scientificWorkKeyV2(id,hash,'generation')+'/manifest.json',version_id:'one',sha256:hash}};
 const order:string[]=[],claims=new Set<string>();
 const config={region:async()=>'us-east-1',maxAttempts:async()=>1};
 const clients:any={ddb:{config,send:async(c:any)=>{const key=c.input.TransactItems.at(-1).Put.Item.sk;
 if(claims.has(key))throw Error('duplicate');claims.add(key);order.push('claim');}},
 lambda:{config,send:async(c:any)=>{order.push('invoke');assert.equal(c.input.FunctionName,arn('finalizer'));
 return {StatusCode:200,ExecutedVersion:'1',Payload:Buffer.from(JSON.stringify({schema_version:'2.0.0',request_hash:contentHash(c.input.Payload),outcome:'completed'}))};}}};
 return {host,request,clients,order};
}
test('bound caller reserves before invocation and duplicate never invokes again',async()=>{
 const f=fixture(),call=createFinalizerCallerV2(f.host,f.clients,()=>100),p=encodeFinalizerRequestV2(f.request),s=new AbortController().signal;
 f.host.plan.finalizer.functionArn='changed-after-construction';
 await call(p,s);assert.deepEqual(f.order,['claim','invoke']);
 await assert.rejects(call(p,s),/duplicate/);assert.deepEqual(f.order,['claim','invoke']);
});
test('wrong workflow and invalid timing fail before any I/O',async()=>{
 for(const patch of [{executionArn:'arn:aws:states:us-east-1:000000000000:execution:other:run'},
  {deadline:221},{validatorDeadline:191},{validatorDeadline:100},{deadline:215}]){
  const f=fixture(),call=createFinalizerCallerV2(f.host,f.clients,()=>100);
  await assert.rejects(call(encodeFinalizerRequestV2({...f.request,...patch}),new AbortController().signal));assert.deepEqual(f.order,[]);
 }
});
test('underfunded, stale-rate and undersized worker window plans fail during construction',()=>{
 for(const change of [(h:any)=>h.envelope.overheadMicroUsd=1,(h:any)=>h.plan.rateValidUntil=999,
 (h:any)=>h.plan.finalizer.workerWindowSeconds=600]){const f=fixture();change(f.host);assert.throws(()=>createFinalizerCallerV2(f.host,f.clients));}
});
