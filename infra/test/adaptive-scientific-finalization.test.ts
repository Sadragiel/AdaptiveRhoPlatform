import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectAdaptiveScientificExecution,reduceAdaptiveScientificExecution} from '../lib/adaptive-scientific-finalization.js';
import {finalizationFixture,signal,clock} from './fixtures/adaptive-scientific.js';
import {hash,h} from './fixtures/adaptive-result.js';
const run=(x:Awaited<ReturnType<typeof finalizationFixture>>)=>inspectAdaptiveScientificExecution(x.body,x.options,x.scope,x.ports,signal,clock);
test('read-only finalizer closes accepted chain without inventing billing/speedup or accepting copied receipts',async()=>{
 const x=await finalizationFixture(),before=JSON.stringify(x.state),receipt=await run(x),result=JSON.parse(reduceAdaptiveScientificExecution(receipt).canonical);
 assert.equal(result.datasetSplit,'test');assert.equal(result.completedAttempts,1);assert.equal(result.discreteLog,'203');
 assert.equal(result.activeReservations,0);assert.equal(result.reservedMicroUsd,100);assert.equal(result.billingUsd,null);assert.equal(result.comparativeSpeedup,null);
 assert.equal(result.metricsIndependentlyVerified,false);assert.equal(JSON.stringify(x.state),before);
 assert.throws(()=>reduceAdaptiveScientificExecution({...receipt}),/trusted/);assert.ok(Object.isFrozen(receipt));
});
for(const [label,mutate]of Object.entries<(x:any)=>void>({active:x=>x.state.Campaign.Starts[0].TaskStopped=false,
 aborted:x=>x.state.Cancelled=true,missingReceipt:x=>x.rows.clear(),missingDispatch:x=>x.effects.clear(),origin:x=>x.scope.initialSessionHash=h('9'),
 lineage:x=>x.scope.lineageHash=h('9'),runtime:x=>x.scope.runtimeInventoryHash=h('9'),validator:x=>x.scope.validatorSourceHash=h('9'),
 running:x=>{const old=x.ports.observe;x.ports.observe=async(...a:any[])=>({...await old(...a),lastStatus:'RUNNING'});},
 exit:x=>{const old=x.ports.observe;x.ports.observe=async(...a:any[])=>{const t=await old(...a);t.containers[0].exitCode=1;return t;};},
 object:x=>x.objects.set([...x.objects.keys()][0],Buffer.from('corrupt')),
 equation:x=>{const old=x.ports.equation.verify;x.ports.equation.verify=async(...a:any[])=>({...await old(...a),discreteLog:'wrong'});},
 parentRace:x=>{const old=x.ports.equation.verify;x.ports.equation.verify=async(...a:any[])=>{x.snapshot.revision++;return old(...a);};},
 sessionRace:x=>{const old=x.ports.equation.verify;x.ports.equation.verify=async(...a:any[])=>{x.state.Revision++;return old(...a);};}}))
 test('finalizer fails closed: '+label,async()=>{const x=await finalizationFixture();mutate(x);await assert.rejects(run(x));});
test('failed attempts and aborted prior epochs remain in complete final aggregate/reserve',async()=>{
 const x=await finalizationFixture(),t=x.state.Campaign.Starts[0],d=JSON.parse(x.effects.get(t.Token)!),token='00000000-0000-0000-0000-000000000009',
  failed={...t,Token:token,EpochId:'old',PlanHash:h('9'),Outcome:2},taskId=x.expectation.taskId.replace(/1{32}$/, '2'.repeat(32));
 d.token=token;d.epochId='old';d.planHash=failed.PlanHash;const original=d.input.key;d.input.key=original.replace('/initial/','/old/');
 x.objects.set(JSON.stringify([d.input.key,d.input.version]),x.objects.get(JSON.stringify([original,d.input.version]))!);x.effects.set(token,JSON.stringify(d));
 x.state.Campaign.Starts.unshift(failed);x.state.Tasks.push({Token:token,Fence:1,TaskId:taskId});
 x.state.Results.push({Token:token,Fence:1,PlanHash:failed.PlanHash,Outcome:2,ArtifactHash:h('8')});
 x.state.Campaign.Closures.unshift({EpochId:'old',Completed:false,Reason:'failed'});
 const accepted=await run(x),r=JSON.parse(reduceAdaptiveScientificExecution(accepted).canonical),e=JSON.parse(accepted.canonical);
 assert.equal(r.failedAttempts,1);assert.equal(r.attempts,2);assert.equal(r.abortedEpochs,1);assert.equal(r.reservedMicroUsd,200);
 assert.equal(e.attestations[0].equation,null);assert.equal(e.report.attempts[0].acceptance,null);
 x.effects.delete(token);await assert.rejects(run(x),/dispatch absent/);
});
test('AccessDenied and cancellation propagate; no inferred successful finalization',async()=>{
 const x=await finalizationFixture();x.ports.observe=async()=>{throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};await assert.rejects(run(x),/denied/);
 const abort=new AbortController();abort.abort();await assert.rejects(inspectAdaptiveScientificExecution(x.body,x.options,x.scope,x.ports,abort.signal,clock));
});
