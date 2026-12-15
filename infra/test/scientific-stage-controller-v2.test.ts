import {test} from 'node:test';import assert from 'node:assert/strict';
import {controlScientificStageAttemptV2,type StageControllerPlanV2} from '../lib/scientific-stage-controller-v2.js';
const account='000000000000',hash='sha256:'+'a'.repeat(64),campaign='v2-controller';
const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:campaign,configuration_hash:hash,dependencies:[],task_token:'private-fixture'});
const plan:StageControllerPlanV2={campaignId:campaign,configurationHash:hash,stage:'generation',attempt:'g0',
 executionArn:`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:test`,launchToken:'12345678-1234-4123-8123-123456789abc',
 dispatch:{version:'14B.scientific-dispatch.2',cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
 task_definition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-scientific-generation:1`,image_digest:hash,code_revision:'b'.repeat(40),deadline:200,
 settings:{key:`jobs/v2/generation/${campaign}/${'a'.repeat(64)}/settings/${'a'.repeat(64)}`,version_id:'v1',sha256:hash,bytes:2}}};
function fixture(failure=''){
 const calls:string[]=[];let reserved=false;const signal=new AbortController();
 const visit=(name:string)=>{calls.push(name);if(name===failure)throw Error('uncertain '+name);};
 const ports={inspectWorkflow:async()=>{visit('inspect');},reserveInputs:async()=>{const created=!reserved;reserved=true;visit('reserve');return {created};},
 bindDispatch:async()=>{visit('bind');},launch:async()=>{visit('launch');return {taskArn:'fixture-task'};}};
 return {calls,signal,run:(p=plan)=>controlScientificStageAttemptV2(body,p,ports,signal.signal,()=>100)};
}
test('controller binds reservation and dispatch before one launch, refuses duplicate',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{taskArn:'fixture-task'});assert.deepEqual(f.calls,['inspect','reserve','bind','inspect','launch']);
 await assert.rejects(f.run(),/reconcile/);assert.equal(f.calls.filter(x=>x==='launch').length,1);
});
test('uncertain reservation, binding or launch never retries automatically or on replay',async()=>{
 for(const at of ['reserve','bind','launch']){const f=fixture(at);await assert.rejects(f.run(),/uncertain/);await assert.rejects(f.run());
 assert.equal(f.calls.filter(x=>x==='launch').length,at==='launch'?1:0);}
});
test('foreign, expired and aborted plans have no side effects',async()=>{
 for(const p of [{...plan,campaignId:'v2-other'},{...plan,executionArn:plan.executionArn.replace(account,'111111111111')},
 {...plan,dispatch:{...plan.dispatch,deadline:100}}]){const f=fixture();await assert.rejects(f.run(p));assert.deepEqual(f.calls,[]);}
 const f=fixture();f.signal.abort();await assert.rejects(f.run());assert.deepEqual(f.calls,[]);
});
