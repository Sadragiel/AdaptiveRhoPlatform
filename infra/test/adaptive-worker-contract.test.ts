import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {validateAdaptiveProgress,validateAdaptiveProgressOrder} from '../lib/adaptive-scientific-worker.js';
import {verifyAdaptiveResult} from '../lib/adaptive-result.js';
import type {AdaptiveTaskDispatch} from '../lib/adaptive-task-lifecycle.js';

import {fixture,hash} from './fixtures/adaptive-result.js';
const h=(c:string)=>'sha256:'+c.repeat(64);
const file=(x:any)=>{const b=Buffer.from(JSON.stringify(x));return {base64:b.toString('base64'),sha256:contentHash(b)};};
test('adaptive artifact integrity is not silently called independent mathematical acceptance',async()=>{
 const f=await fixture(),proof=verifyAdaptiveResult(f.input,Buffer.from(JSON.stringify(f.r)),f.expectation);
 assert.equal(proof.discreteLog,'203');assert.equal(proof.equationVerified,false);
});
for(const [label,change]of Object.entries<(r:any)=>unknown>({task:(r:any)=>r.TaskId+='x',fence:(r:any)=>r.Progress.Fence++,partition:(r:any)=>r.Progress.Partition++,
 plan:(r:any)=>r.Progress.PlanHash=h('f'),extra:(r:any)=>r.extra=1,missing:(r:any)=>delete r.Progress.Telemetry.Steps,
 negative:(r:any)=>r.Progress.Telemetry.Steps=-1,sequence:(r:any)=>r.Progress.Telemetry.Sequence=128,final:(r:any)=>r.Progress.Telemetry.Final=1,
 queue:(r:any)=>r.Progress.Telemetry.QueueDepth=9,experiment:(r:any)=>r.Progress.Telemetry.ExperimentId='other',
 zeroElapsed:(r:any)=>r.Progress.Telemetry.ElapsedSeconds=0,int32Overflow:(r:any)=>r.Progress.Telemetry.SubmittedPoints=2147483648,
 capacityOverflow:(r:any)=>r.Progress.Telemetry.QueueCapacity=2147483648})){
 test('progress rejects '+label,async()=>{const f=await fixture();change(f.report);assert.throws(()=>validateAdaptiveProgress(JSON.stringify(f.report),f.expectation.dispatch,f.expectation.taskId));});
}
for(const [label,change]of Object.entries<(s:any)=>unknown>({counter:(s:any)=>s.logical_metrics.steps++,unverified:(s:any)=>s.verified=false,scalar:(s:any)=>s.discrete_log='204',
 experiment:(s:any)=>s.experiment_id='other',context:(s:any)=>s.context_id='other',workers:(s:any)=>s.worker_count=2,signature:(s:any)=>s.logical_signature='bad'})){
 test('result rejects rehashed scientific '+label,async()=>{
  const f=await fixture();change(f.science);f.r.files['result.json']=file(f.science);
  const manifest=JSON.parse(Buffer.from(f.r.files['manifest.json'].base64,'base64').toString());manifest.result_sha256=f.r.files['result.json'].sha256;
  f.r.files['manifest.json']=file(manifest);assert.throws(()=>verifyAdaptiveResult(f.input,Buffer.from(JSON.stringify(f.r)),{...f.expectation,resultHash:hash(f.r)}));
 });
}
test('final progress bytes must be the independently expected sink digest',async()=>{
 const f=await fixture();f.report.Progress.Telemetry.Steps++;f.r.finalObservation=file(f.report);
 assert.throws(()=>verifyAdaptiveResult(f.input,Buffer.from(JSON.stringify(f.r)),{...f.expectation,resultHash:hash(f.r)}));
});

test('host and durable inbox require strictly increasing elapsed time, as the C# reducer does',async()=>{
 const f=await fixture(),prior=structuredClone(f.report);prior.Progress.Telemetry.Final=false;
 f.report.Progress.Telemetry.Sequence=1;
 assert.throws(()=>validateAdaptiveProgressOrder(f.report,prior,128,1000001,2000),/counters/);
 f.report.Progress.Telemetry.ElapsedSeconds=1.1;
 assert.doesNotThrow(()=>validateAdaptiveProgressOrder(f.report,prior,128,1000001,2000));
});
