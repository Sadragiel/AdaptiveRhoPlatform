import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeFinalizerRequestV2,parseFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {receiveFinalizerV2} from '../lib/scientific-finalizer-recipient-v2.js';
import {dispatchFinalizerV2} from '../lib/scientific-finalizer-dispatch-v2.js';
import {scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {makeScientificFinalizerHandlerV2} from '../lib/scientific-finalizer-handler-v2.js';
import {finalizerInvokePortV2} from '../lib/scientific-finalizer-invoke-v2.js';

import {encodeFinalizerEnvelopeV2,decodeFinalizerEventV2} from '../lib/scientific-finalizer-envelope-v2.js';
function fixture(mode:'initial'|'resume'='initial') {
 const hash='sha256:'+'a'.repeat(64),id='v2-recipient';
 const scope={campaignId:id,configurationHash:hash,grantHash:'sha256:'+'b'.repeat(64),
  functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1'};
 const value={schema_version:'2.0.0' as const,stage:'generation' as const,mode,
  body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:hash,
   dependencies:[],task_token:'never-log-this'}),proposed:{stage:'generation' as const,experiment_id:id,
    configuration_hash:hash,key:scientificWorkKeyV2(id,hash,'generation')+'/manifest.json',version_id:'one',sha256:hash},
  executionArn:'arn:aws:states:us-east-1:000000000000:execution:workflow:run',validatorDeadline:150,deadline:200};
 return {scope,value,payload:encodeFinalizerRequestV2(value)};
}

test('strict canonical request rejects duplicate/unknown keys, corruption and cross-stage references',()=>{
 const f=fixture();assert.deepEqual(parseFinalizerRequestV2(f.payload),f.value);
 const raw=f.payload.toString();
 for(const bytes of [Buffer.from(' '+raw),Buffer.from(raw.replace('{','{"mode":"initial",')),
  Buffer.from(JSON.stringify({...f.value,extra:true})),Buffer.from([0xff]),
  Buffer.from(JSON.stringify({...f.value,proposed:{...f.value.proposed,stage:'training'}}))])
   assert.throws(()=>parseFinalizerRequestV2(bytes));
});

test('recipient checks exact durable dispatch binding and claims once before application',async()=>{
 const f=fixture();let claimed=false;const order:string[]=[];
 const client:any={config:{maxAttempts:async()=>1},send:async(c:any)=>{
  const [grant,update]=c.input.TransactItems;
  assert.equal(grant.ConditionCheck.ExpressionAttributeValues[':function'],f.scope.functionArn);
  assert.equal(update.Update.ExpressionAttributeValues[':payload'],contentHash(f.payload));
  assert.match(update.Update.ConditionExpression,/attribute_not_exists\(recipient_claimed\)/);
  if(claimed)throw new Error('duplicate');claimed=true;order.push('claim');}};
 const run=()=>receiveFinalizerV2(client,'table',f.scope,f.payload,f.scope.functionArn,
  async()=>{order.push('run');return 'done';},new AbortController().signal,()=>100);
 assert.equal(await run(),'done');await assert.rejects(run(),/duplicate/);
 assert.deepEqual(order,['claim','run']);
});

test('uncertain receipt transaction never enters application or retries',async()=>{
 const f=fixture();let calls=0;const client:any={config:{maxAttempts:async()=>1},send:async()=>{calls++;throw new Error('uncertain');}};
 await assert.rejects(receiveFinalizerV2(client,'table',f.scope,f.payload,f.scope.functionArn,
  async()=>assert.fail('application entered'),new AbortController().signal,()=>100),/uncertain/);
 assert.equal(calls,1);
});

test('wrong host, wrong campaign, expired initial or replay-prone SDK fails before transaction',async()=>{
 const f=fixture();const client:any={config:{maxAttempts:async()=>1},send:async()=>assert.fail('transaction')};
 for(const [scope,arn,now] of [[f.scope,f.scope.functionArn.replace(':1',':2'),100],
  [{...f.scope,campaignId:'v2-other'},f.scope.functionArn,100],[f.scope,f.scope.functionArn,151]] as const)
  await assert.rejects(receiveFinalizerV2(client,'table',scope,f.payload,arn,async()=>assert.fail('run'),new AbortController().signal,()=>now));
 client.config.maxAttempts=async()=>2;
 await assert.rejects(receiveFinalizerV2(client,'table',f.scope,f.payload,f.scope.functionArn,
  async()=>assert.fail('run'),new AbortController().signal,()=>100),/retries/);
});

test('receipt-only resume can outlive validator deadline but never stage deadline',async()=>{
 const f=fixture('resume');let calls=0;const client:any={config:{maxAttempts:async()=>1},send:async()=>{calls++;}};
 await receiveFinalizerV2(client,'table',f.scope,f.payload,f.scope.functionArn,async()=>{},new AbortController().signal,()=>151);
 await assert.rejects(receiveFinalizerV2(client,'table',f.scope,f.payload,f.scope.functionArn,
  async()=>assert.fail('run'),new AbortController().signal,()=>200));assert.equal(calls,1);
});

test('caller refuses payload/stage envelope disagreement before reservation',async()=>{
 const f=fixture();const client:any={config:{maxAttempts:async()=>1},send:async()=>assert.fail('reserve')};
 await assert.rejects(dispatchFinalizerV2(client,'table',{...f.scope,stage:'training',mode:'initial',payload:f.payload,deadline:200},
  async()=>assert.fail('invoke'),new AbortController().signal,()=>100),/mismatch/);
});

function application() {
 const f=fixture(),order:string[]=[],claims=new Set<string>();let receipt:any,loseReceipt=false;
 const client:any={config:{maxAttempts:async()=>1},send:async(c:any)=>{
  const key=c.input.TransactItems[1].Update.Key.sk;
  if(claims.has(key))throw new Error('duplicate');claims.add(key);order.push('recipient');}};
 const snapshot:any={revision:1,digest:f.scope.configurationHash,canonical:'snapshot',
  registration:{campaignId:f.scope.campaignId,configurationHash:f.scope.configurationHash},
  state:{deadline:200,cancelled:false,attempts:[{id:'one',stage:'generation',stopped:true,taskArn:'task'}]}};
 const services:any={client,table:'table',store:{inspect:async()=>snapshot,inspectWorkflow:async()=>{},
  completed:async()=>assert.fail('no generation ancestor'),
  acceptStageResult:async(_body:any,_stage:any,_attempt:any,_ref:any,accept:any)=>{
   await accept.validate({stage:'generation',experiment_id:f.scope.campaignId,configuration_hash:f.scope.configurationHash},new Map());order.push('commit');},
  claimStageCallback:async()=>f.value.proposed},
  ledger:{claim:async()=>{order.push('validator claim');},saveReceipt:async(_id:any,_stage:any,_grant:any,r:any)=>{
   receipt=r;order.push('receipt');if(loseReceipt)throw new Error('token secret');},
   inspect:async()=>({status:'VERIFIED_RECEIPT',receipt})},
  ports:{pin:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:f.scope.configurationHash},
   scopeHash:f.scope.configurationHash,read:async()=>Buffer.from('{}'),
   observe:async(taskArn:string)=>{order.push('observe');return {taskArn,lastStatus:'STOPPED',exitCode:0};},
   sendSuccess:async()=>{order.push('callback');},invoke:async(input:any)=>{
    order.push('validator');const r=JSON.parse(Buffer.from(input.Payload).toString());
    return {StatusCode:200,ExecutedVersion:'1',Payload:Buffer.from(JSON.stringify({schema_version:'2.0.0',
     request_hash:r.request_hash,code_hash:r.code_hash,verdict:'accepted'}))};}}};
 const handler=makeScientificFinalizerHandlerV2(f.scope,services,()=>100);
 const context={invokedFunctionArn:f.scope.functionArn,getRemainingTimeInMillis:()=>120000};
 return {...f,order,services,handler,context,lose:()=>{loseReceipt=true;}};
}

test('application binds recipient to validator, durable receipt, stage commit and callback',async()=>{
 const f=application();const output=await f.handler(f.value,f.context);
 assert.deepEqual(f.order,['recipient','observe','validator claim','validator','receipt','commit','callback']);
 assert.equal(output.request_hash,contentHash(f.payload));
 await assert.rejects(f.handler(f.value,f.context),/inspect durable state/);
 assert.equal(f.order.filter(x=>x==='validator').length,1);
});

test('transport key order does not change request bytes or application ledger identity',async()=>{
 const f=application(),e=encodeFinalizerEnvelopeV2(f.payload);
 const reordered=JSON.parse(JSON.stringify({request_base64:e.request_base64,transport:e.transport,request_hash:e.request_hash}));
 assert.deepEqual(decodeFinalizerEventV2(reordered),f.payload);
 const response=await f.handler(reordered,f.context);
 assert.equal(response.request_hash,contentHash(f.payload));
 assert.deepEqual(f.order,['recipient','observe','validator claim','validator','receipt','commit','callback']);
 await assert.rejects(f.handler(f.value,f.context));
 assert.equal(f.order.filter(x=>x==='validator').length,1);
});
test('corrupt, noncanonical or expanded envelope fails before recipient I/O',async()=>{
 const f=application(),e=encodeFinalizerEnvelopeV2(f.payload);
 const invalidBytes=Buffer.from(' '+f.payload.toString());
 for(const bad of [{...e,extra:true},{...e,transport:'unknown'},
  {...e,request_hash:'sha256:'+'0'.repeat(64)},{...e,request_base64:e.request_base64+'\n'},
  {...e,request_base64:'A'.repeat(87388)},
  {...e,request_base64:invalidBytes.toString('base64'),request_hash:contentHash(invalidBytes)}]){
  await assert.rejects(f.handler(bad,f.context),/inspect durable state/);
 }
 assert.deepEqual(f.order,[]);
 assert.throws(()=>encodeFinalizerEnvelopeV2(invalidBytes));
});

test('application resumes a saved receipt without another validator or leaking errors',async()=>{
 const f=application();f.lose();
 await assert.rejects(f.handler(f.value,f.context),e=>e instanceof Error&&!e.message.includes('secret'));
 assert.ok(!f.order.includes('commit'));f.order.length=0;
 await f.handler({...f.value,mode:'resume'},f.context);
 assert.deepEqual(f.order,['recipient','observe','commit','callback']);
});

test('short Lambda context rejects before any I/O',async()=>{
 const f=application();await assert.rejects(f.handler(f.value,{...f.context,getRemainingTimeInMillis:()=>4000}));
 assert.deepEqual(f.order,[]);
});

test('synchronous SDK checks completed response identity and forbids retry configuration',async()=>{
 const f=fixture();let count=0;const good={StatusCode:200,ExecutedVersion:'1',Payload:Buffer.from(JSON.stringify({
  schema_version:'2.0.0',request_hash:contentHash(f.payload),outcome:'completed'}))};let response:any=good;
 const client:any={config:{maxAttempts:async()=>1,region:async()=>'us-east-1'},send:async(c:any)=>{
  count++;assert.equal(c.input.InvocationType,'RequestResponse');return response;}};
 const invoke=()=>finalizerInvokePortV2(client)(f.scope.functionArn,f.payload,new AbortController().signal);
 await invoke();
 for(const bad of [{...good,StatusCode:202},{...good,ExecutedVersion:'2'},{...good,FunctionError:'Unhandled'},
  {...good,Payload:Buffer.from('{}')}]){response=bad;await assert.rejects(invoke(),/unconfirmed/);}
 client.config.maxAttempts=async()=>2;await assert.rejects(invoke(),/configuration/);assert.equal(count,5);
});
