import {test} from 'node:test';import assert from 'node:assert/strict';
import {makeScientificDispatcherHostV2,type DispatcherPinsV2} from '../lib/scientific-dispatcher-host-v2.js';
const a='000000000000',h='sha256:'+'a'.repeat(64);
const pins:DispatcherPinsV2={dispatcherArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-dispatcher:1`,observer:{account:a,campaignId:'v2-host',configurationHash:h,scopeHash:h,
 pin:{functionArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-validator:1`,codeHash:h},availableMicroUsd:200000,
 observerPlan:{functionArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-observer:1`,workflowVersionArn:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-observer:1`,memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25}}};
const event={enteredTime:'1970-01-01T00:01:40Z',executionArn:`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-scientific-v2:run`,work:{schema_version:'2.0.0',task_class:'generation',experiment_id:'v2-host',configuration_hash:h,dependencies:[],task_token:'private-token'}};
const context:any={invokedFunctionArn:pins.dispatcherArn,getRemainingTimeInMillis:()=>30000};
function fixture(fail=''){
 const calls:string[]=[];let signal:AbortSignal|undefined;
 const host=makeScientificDispatcherHostV2(pins,()=>{calls.push('create');return {ports:{
  bind:async(_b,_s,_e,_t,s)=>{signal=s;calls.push('bind');if(fail==='bind')throw Error('private-token');return {parentDeadline:1000,campaignDeadline:2000};},
  start:async()=>{calls.push('start');return {executionArn:`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-scientific-observer:run`};},
  enqueue:async()=>{calls.push('send');return {MessageId:'id'};}},close(){calls.push('close');if(fail==='close')throw Error('private-token');}};},()=>100);
 return {host,calls,signal:()=>signal};
}
test('dispatcher host composes ordered route, aborts signal and closes clients',async()=>{
 const f=fixture();assert.deepEqual(await f.host(event,context),{dispatched:true});
 assert.deepEqual(f.calls,['create','bind','start','send','close']);assert.equal(f.signal()?.aborted,true);
});
test('invalid event/version/time constructs no AWS clients',async()=>{
 const f=fixture();await assert.rejects(f.host({},context));
 await assert.rejects(f.host(event,{...context,invokedFunctionArn:pins.dispatcherArn.replace(':1',':2')}));
 await assert.rejects(f.host(event,{...context,getRemainingTimeInMillis:()=>100}));assert.deepEqual(f.calls,[]);
 assert.throws(()=>makeScientificDispatcherHostV2({...pins,dispatcherArn:pins.dispatcherArn.replace(':1',':latest')}));
});
test('lookup and cleanup failures are sanitized with no repeated dispatch',async()=>{
 for(const failure of ['bind','close']){const f=fixture(failure);
  await assert.rejects(f.host(event,context),(e:any)=>e.message==='scientific dispatch unconfirmed; reconcile before retry');
  assert.equal(f.calls.filter(x=>x==='close').length,1);assert.equal(f.signal()?.aborted,true);
  assert.equal(f.calls.filter(x=>x==='send').length,failure==='bind'?0:1);
 }
});
