import test from 'node:test';import assert from 'node:assert/strict';
import {finalCutoverSimulator} from './fixtures/adaptive-final-cutover.js';
import {composeFinalCutoverRelease} from '../scripts/support/adaptive-final-cutover-ports.js';
import {adaptiveReleaseCutoverReadScope} from '../scripts/support/adaptive-release-aws-session.js';
const writes=(f:any)=>f.calls.filter((x:any)=>['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(x.op));
test('parent and upstream activation consume receipts, inspect full routing/IAM/graph and enable only five functions',async()=>{
  const f=await finalCutoverSimulator(),parent=f.begin('parent-cutover');assert.equal((await parent.run()).status,'complete');assert.equal(parent.c.projection.modified.length,2);
  const parentCalls=f.calls.length;assert(parentCalls+3<=1000);
  const activation=f.begin('upstream-activation');assert.equal((await activation.run()).status,'complete');assert.equal(activation.c.projection.modified.length,5);assert.equal(writes(f).length,6);assert(f.calls.length-parentCalls+3<=1000);
  for(const id of activation.c.projection.modified)assert.equal(f.state.execution.Resources[id].Properties.ReservedConcurrentExecutions,1);
  assert(f.calls.filter(x=>x.op==='dynamodb:get-item').every(x=>x.input.ConsistentRead===true));assert(!f.calls.some(x=>/invoke|run-task|start-execution|put-item/.test(x.op)));
  assert(!JSON.stringify(f.saved).includes('000000000000'));const n=f.calls.length;assert.equal((await activation.run()).status,'already-complete');assert.equal(f.calls.length,n);
});
for(const fault of ['controller-dependency-metadata','scientific-workflow-dependency-metadata','scientific-workflow-dependency-partial','controller-dependency-extra'])test('upstream activation rejects '+fault+' before execute',async()=>{
  const f=await finalCutoverSimulator();await f.begin('parent-cutover').run();const step=f.begin('upstream-activation'),n=writes(f).length;f.state.fault=fault;
  await assert.rejects(step.run());assert.equal(writes(f).filter((x:any)=>x.op==='cloudformation:execute-change-set').length,1);
  assert.equal(writes(f).length,n+2,'only template publication and change-set creation may precede review rejection');
});
for(const phase of ['parent-cutover','upstream-activation'] as const)for(const fault of ['registry','registry-missing','plan-bytes','parent-graph','parent-iam','upstream-iam','task-inactive','active-task','active-workflow','stale-readiness','dynamodb:get-item'])test(phase+' fails closed before writes: '+fault,async()=>{
  const f=await finalCutoverSimulator();if(phase==='upstream-activation')await f.begin('parent-cutover').run();const step=f.begin(phase),n=writes(f).length;f.state.fault=fault;await assert.rejects(step.run());assert.equal(writes(f).length,n);
});
for(const phase of ['parent-cutover','upstream-activation'] as const)for(const fault of ['function-drift','concurrency'])test(phase+' postreadback drift cannot complete: '+fault,async()=>{
  const f=await finalCutoverSimulator();if(phase==='upstream-activation')await f.begin('parent-cutover').run();const step=f.begin(phase);f.state.fault=fault;await assert.rejects(step.run());assert(!f.records.has(phase+'/complete'));
});
for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])test('last activation reconciles lost '+op+' without replay',async()=>{
  const f=await finalCutoverSimulator();await f.begin('parent-cutover').run();const s=f.begin('upstream-activation'),n=writes(f).filter((x:any)=>x.op===op).length;f.state.lostAck=op;
  await assert.rejects(s.run(),/lost acknowledgement/);await s.run('reconcile');assert(['complete','already-complete'].includes((await s.run()).status));assert.equal(writes(f).filter((x:any)=>x.op===op).length,n+1);
});
test('activation requires installed whole parent graph and matching registry/qualified predecessor',async()=>{
  const f=await finalCutoverSimulator();await f.begin('parent-cutover').run();const s=f.begin('upstream-activation');
  for(const mutate of [(x:any)=>x.other.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString={},(x:any)=>x.row.digest='invalid',
    (x:any)=>x.before.Resources.ScientificV2FinalizerCompanion.Properties.StateMachineType='EXPRESS',
    (x:any)=>x.observations.Dispatcher.function.Configuration.FunctionArn+='9',(x:any)=>delete x.retained[Object.keys(x.retained)[0]]]){const bad=structuredClone(s.input);mutate(bad);assert.throws(()=>composeFinalCutoverRelease(bad));}
});
test('registry API is only a consistent exact-key read, never scan/write or funding',()=>{
  const q={TableName:'adaptive-rho-dev-control-metadata',ConsistentRead:true,Key:{pk:{S:'SCIENTIFIC_UPSTREAM_RUNTIME#v2-local'},sk:{S:'BINDING'}}};adaptiveReleaseCutoverReadScope('000000000000','dynamodb:get-item',q);
  for(const mutate of [(x:any)=>x.ConsistentRead=false,(x:any)=>x.Key.pk.S='SCIENTIFIC_CAMPAIGN#v2-local',(x:any)=>x.TableName='other',(x:any)=>x.ProjectionExpression='pk']){const bad=structuredClone(q);mutate(bad);assert.throws(()=>adaptiveReleaseCutoverReadScope('000000000000','dynamodb:get-item',bad));}
});
