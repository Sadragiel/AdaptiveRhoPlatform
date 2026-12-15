import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchFinalizerV2,finalizerReservationV2} from '../lib/scientific-finalizer-dispatch-v2.js';
import {finalizerTransactionSdkV2} from '../lib/scientific-finalizer-transaction-sdk-v2.js';
import {encodeFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
function payload(mode:'initial'|'resume') {
 const id='v2-dispatch',hash='sha256:'+'a'.repeat(64);
 return encodeFinalizerRequestV2({schema_version:'2.0.0',stage:'generation',mode,
  body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:hash,
   dependencies:[],task_token:'private-token'}),proposed:{stage:'generation',experiment_id:id,configuration_hash:hash,
   key:scientificWorkKeyV2(id,hash,'generation')+'/manifest.json',version_id:'one',sha256:hash},
  executionArn:'arn:aws:states:us-east-1:000000000000:execution:workflow:run',validatorDeadline:150,deadline:200});
}
const request={campaignId:'v2-dispatch',configurationHash:'sha256:'+'a'.repeat(64),stage:'generation' as const,
 mode:'initial' as const,grantHash:'sha256:'+'b'.repeat(64),functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',
 payload:payload('initial'),deadline:200};
test('claim happens before invocation and resume requires initial claim',async()=>{
 for(const mode of ['initial','resume'] as const){
  const order:string[]=[];const client:any={config:{maxAttempts:async()=>1},send:async(c:any)=>{
   const items=c.input.TransactItems;assert.equal(items.length,mode==='initial'?2:3);
   assert.equal(items.at(-1).Put.Key,undefined);
   assert.equal(items.at(-1).Put.Item.sk,`FINALIZER_DISPATCH#generation#${mode}`);
   assert.equal(items.at(-1).Put.ConditionExpression,'attribute_not_exists(pk)');order.push('claim');}};
  await dispatchFinalizerV2(client,'table',{...request,mode,payload:payload(mode)},async()=>{order.push('invoke');},new AbortController().signal,()=>100);
  assert.deepEqual(order,['claim','invoke']);
 }
});
test('uncertain claim never invokes or retries',async()=>{
 let calls=0;const client:any={config:{maxAttempts:async()=>1},send:async()=>{calls++;throw new Error('unknown');}};
 await assert.rejects(dispatchFinalizerV2(client,'table',request,async()=>assert.fail('invoked'),new AbortController().signal,()=>100),/unknown/);
 assert.equal(calls,1);
});

test('SDK reservation preserves document transaction and never contains callback token',()=>{
 for(const mode of ['initial','resume'] as const){
  const r={...request,mode,payload:payload(mode)},native=finalizerReservationV2('adaptive-rho-dev-control-metadata',r,100);
  const sdk=finalizerTransactionSdkV2(r,100);
  const decode=(record:any)=>Object.fromEntries(Object.entries(record).map(([k,v]:[string,any])=>[k,v.S??v.BOOL??Number(v.N)]));
  for(const item of sdk.TransactItems){const op:any=Object.values(item)[0];
   for(const key of ['Key','Item','ExpressionAttributeValues'])if(op[key])op[key]=decode(op[key]);}
  assert.deepEqual(sdk,native);assert.ok(!JSON.stringify(sdk).includes('private-token'));
 }
});
test('same logical request always competes for same slot; changed payload cannot create another slot',()=>{
 const a=finalizerReservationV2('table',request,100);
 const changed=JSON.parse(request.payload.toString());changed.executionArn='arn:aws:states:us-east-1:000000000000:execution:workflow:other';
 const b=finalizerReservationV2('table',{...request,payload:encodeFinalizerRequestV2(changed)},100);
 assert.equal(a.TransactItems.at(-1).Put.Item.sk,b.TransactItems.at(-1).Put.Item.sk);
 assert.notEqual(a.TransactItems.at(-1).Put.Item.payload_hash,b.TransactItems.at(-1).Put.Item.payload_hash);
 assert.equal(b.TransactItems.at(-1).Put.ConditionExpression,'attribute_not_exists(pk)');
 assert.throws(()=>finalizerTransactionSdkV2(request,200));
});
