import {test} from 'node:test';import assert from 'node:assert/strict';
import {makeScientificObserverV2} from '../lib/scientific-observer-handler-v2.js';
const h='sha256:'+'a'.repeat(64),account='000000000000',id='v2-observer';
const request={body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:h,dependencies:[],task_token:'private-test-token'}),stage:'generation',executionArn:`arn:aws:states:us-east-1:${account}:execution:parent:run`,parentDeadline:900,campaignDeadline:1000};
const config:any={account,campaignId:id,configurationHash:h,executionArn:request.executionArn,parentDeadline:900,campaignDeadline:1000};
const context:any={invokedFunctionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:1`,getRemainingTimeInMillis:()=>30000};
test('one observer invocation resolves trusted binding, closes runtime and returns only status',async()=>{
 let calls=0,closed=0;
 const handler=makeScientificObserverV2(async()=>config,(()=>({handoff:async()=>{calls++;return {status:'STARTED',executionArn:'hidden',inputHash:h};},close:()=>{closed++;}})) as any);
 assert.deepEqual(await handler({request,attempt:0},context),{status:'STARTED'});assert.equal(calls,1);assert.equal(closed,1);
 await assert.rejects(handler({request,attempt:64},context));assert.equal(calls,1);
});
test('binding mismatch and runtime errors cannot leak capability or invoke on mismatch',async()=>{
 let constructed=0;const factory:any=()=>{constructed++;return {handoff:async()=>{throw Error(request.body);},close(){}};};
 const bad=makeScientificObserverV2(async()=>({...config,parentDeadline:901}),factory);
 await assert.rejects(bad({request,attempt:0},context));assert.equal(constructed,0);
 const handler=makeScientificObserverV2(async()=>config,factory);
 await assert.rejects(handler({request,attempt:0},context),(e:any)=>e.message==='scientific observation unconfirmed; reconcile before retry');
});
