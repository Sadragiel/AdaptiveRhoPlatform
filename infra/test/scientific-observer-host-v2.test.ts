import {test} from 'node:test';import assert from 'node:assert/strict';
import {makeScientificObserverHostV2,parseObserverHostPinsV2,type ObserverHostPinsV2} from '../lib/scientific-observer-host-v2.js';
const account='000000000000',hash='sha256:'+'a'.repeat(64);
const pins:ObserverHostPinsV2={account,campaignId:'v2-host',configurationHash:hash,scopeHash:hash,
 pin:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator:1`,codeHash:hash},
 observerPlan:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:1`,
 workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:1`,memoryMiB:256,
 timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,
 microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25},availableMicroUsd:200000};
const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:'v2-host',configuration_hash:hash,dependencies:[],task_token:'private-token'});
const request={body,stage:'generation',executionArn:`arn:aws:states:us-east-1:${account}:execution:parent:run`,parentDeadline:900,campaignDeadline:1000};
const config:any={...request,account,campaignId:'v2-host',configurationHash:hash,grantHash:hash};
const context:any={invokedFunctionArn:pins.observerPlan.functionArn,getRemainingTimeInMillis:()=>30000};
test('pins reject extra fields, unqualified versions, foreign account and insufficient reserve',()=>{
 assert.deepEqual(parseObserverHostPinsV2(JSON.stringify(pins)),pins);
 for(const p of [{...pins,secret:body},{...pins,availableMicroUsd:1},{...pins,account:'111111111111'},
  {...pins,pin:{...pins.pin,functionArn:pins.pin.functionArn.replace(':1',':latest')}}])
  assert.throws(()=>parseObserverHostPinsV2(JSON.stringify(p)),/invalid immutable/);
 assert.throws(()=>parseObserverHostPinsV2(undefined));
});
test('host verifies funding before resolve/handoff and closes both client sets',async()=>{
 const calls:string[]=[];
 const host=makeScientificObserverHostV2(pins,()=>({funding:async()=>{calls.push('fund');return {validatorGrantHash:hash};},
  resolve:async()=>{calls.push('resolve');return config;},close:()=>{calls.push('clients-close');}}),
  (()=>({handoff:async()=>{calls.push('handoff');return {status:'PENDING'};},close:()=>{calls.push('runtime-close');}})) as any);
 assert.deepEqual(await host({request,attempt:0},context),{status:'PENDING'});
 assert.deepEqual(calls,['fund','resolve','handoff','runtime-close','clients-close']);
});
test('version/event failures construct no clients; grant errors never hand off and sanitize',async()=>{
 let clients=0,closed=0,handoffs=0;
 const host=makeScientificObserverHostV2(pins,()=>{clients++;return {funding:async()=>{throw Error(body);},
  resolve:async()=>config,close:()=>{closed++;}};},(()=>{handoffs++;throw Error('unexpected');}) as any);
 await assert.rejects(host({request,attempt:0},{...context,invokedFunctionArn:pins.observerPlan.functionArn.replace(':1',':2')}));
 await assert.rejects(host({request,attempt:64},context));assert.equal(clients,0);
 await assert.rejects(host({request,attempt:0},context),(e:any)=>e.message==='scientific observation unconfirmed; reconcile before retry');
 assert.equal(clients,1);assert.equal(closed,1);assert.equal(handoffs,0);
});
test('mismatched linked grant never constructs completion runtime',async()=>{
 let closed=0,created=0;
 const host=makeScientificObserverHostV2(pins,()=>({funding:async()=>({validatorGrantHash:'sha256:'+'b'.repeat(64)}),
  resolve:async()=>config,close:()=>{closed++;}}),(()=>{created++;throw Error('unexpected');}) as any);
 await assert.rejects(host({request,attempt:0},context));assert.equal(closed,1);assert.equal(created,0);
});
