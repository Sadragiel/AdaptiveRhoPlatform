import {test} from 'node:test';import assert from 'node:assert/strict';
import {dispatchObservedScientificStageV2} from '../lib/scientific-observed-dispatch-v2.js';
import {scientificObservedWorkflowDefinitionV2} from '../lib/scientific-observed-workflow-v2.js';
import {scientificWorkflowDefinitionV2} from '../lib/scientific-workflow-definition-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
const account='000000000000',hash='sha256:'+'a'.repeat(64);
const queues:any=Object.fromEntries(scientificStagesV2.map(s=>[s,`https://sqs.us-east-1.amazonaws.com/${account}/adaptive-rho-dev-scientific-v2-${s}`]));
const scope={account,campaignId:'v2-dispatch',configurationHash:hash,queues};
const event={enteredTime:'1970-01-01T00:01:40.000Z',executionArn:`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:test`,
 work:{schema_version:'2.0.0',task_class:'generation',experiment_id:'v2-dispatch',configuration_hash:hash,dependencies:[],task_token:'private-token'}};
function fixture(failure=''){
 const calls:string[]=[];let claimed=false;
 const ports:any={bind:async()=>{calls.push('bind');if(claimed)throw Error('duplicate');claimed=true;if(failure==='bind')throw Error('lost bind');return {parentDeadline:1000,campaignDeadline:2000,bodyHash:hash,enteredAt:100,campaignId:scope.campaignId};},
 start:async(r:any)=>{calls.push('start');assert.equal(Object.keys(r).sort().join(','),'body,campaignDeadline,executionArn,parentDeadline,stage');assert.equal(r.body,JSON.stringify(event.work));assert.equal(r.parentDeadline,1000);if(failure==='start')throw Error('lost start');return {executionArn:`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-observer:test`};},
 enqueue:async(q:string,body:string)=>{calls.push('send');assert.equal(q,queues.generation);assert.equal(body,JSON.stringify(event.work));if(failure==='send')throw Error('lost send');return {MessageId:'message'};}};
 return {calls,run:(e:any=event)=>dispatchObservedScientificStageV2(scope,e,ports,new AbortController().signal,()=>100)};
}
test('trusted dispatch binds timing then starts observer before one queue send',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{dispatched:true});assert.deepEqual(f.calls,['bind','start','send']);
 await assert.rejects(f.run(),/duplicate/);assert.equal(f.calls.filter(x=>x==='send').length,1);
});
test('uncertain bind/start/send cannot be replayed into a second dispatch',async()=>{
 for(const stage of ['bind','start','send']){const f=fixture(stage);await assert.rejects(f.run());await assert.rejects(f.run(),/duplicate/);
  assert.equal(f.calls.filter(x=>x==='send').length,stage==='send'?1:0);assert.ok(f.calls.filter(x=>x==='start').length<=1);}
});
test('stale or foreign input is rejected before any side effects',async()=>{
 for(const changed of [{...event,enteredTime:'1970-01-01T00:00:01Z'},{...event,enteredTime:'invalid'},
  {...event,work:{...event.work,experiment_id:'v2-foreign'}},{...event,executionArn:event.executionArn.replace(account,'111111111111')}]){
  const f=fixture();await assert.rejects(f.run(changed));assert.deepEqual(f.calls,[]);
 }
});
test('opt-in workflow routes six callback waits through pinned dispatcher with AWS entry time',()=>{
 const arn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:1`;
 const base=scientificWorkflowDefinitionV2(queues,'gate'),next=scientificObservedWorkflowDefinitionV2(queues,'gate',arn);
 for(const s of scientificStagesV2){const key=`Dispatch${s[0].toUpperCase()+s.slice(1)}`,a=next.States[key];
  assert.equal(a.Resource,'arn:aws:states:::lambda:invoke.waitForTaskToken');assert.equal(a.TimeoutSeconds,900);
  assert.deepEqual(a.Parameters.Payload.work,base.States[key].Parameters.MessageBody);
  assert.equal(a.Parameters.Payload['enteredTime.$'],'$$.State.EnteredTime');assert.equal(a.Parameters.Payload.work['task_token.$'],'$$.Task.Token');
  assert.equal(a.Retry,undefined);assert.equal(a.ResultPath,base.States[key].ResultPath);
 }
 assert.deepEqual(next.States.Begin,base.States.Begin);assert.deepEqual(next.States.Cancel,base.States.Cancel);
 assert.throws(()=>scientificObservedWorkflowDefinitionV2(queues,'gate',arn.replace(':1',':latest')));
});
