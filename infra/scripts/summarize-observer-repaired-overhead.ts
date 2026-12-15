/** Offline interpretation of the existing run. No AWS clients or subprocesses. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
const dir=resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/operator');
assert.equal(process.argv.length,2,'offline script accepts no account or execution arguments');
const hashes:Record<string,string>={};
const load=(name:string)=>{const b=readFileSync(join(dir,name));hashes[name]=contentHash(b);return JSON.parse(b.toString('utf8'));};
const extraction=load('result-extract.redacted.json'),extra=load('overhead-readback.redacted.json'),status=load(extraction.operatorStatusSource);
const old=load('monitor-195516b6-289f-42d4-a073-9433ce6915ee.json');
assert.equal(hashes['result-extract.redacted.json'],extra.sourceExtractHash);
assert(status.status==='SUCCEEDED'&&status.artifactIntegrityVerified&&status.safeClosureVerified);
for(const evidence of [extra,status,old])assert.equal(evidence.campaign,extraction.campaign);
assert(extra.readOnly&&extra.awsWrites===0&&extra.newRuns===0);assert.equal(extra.s3Reads,6);
for(const [name,source]of Object.entries<any>(extra.sources)){
 const stage=name.split('/')[0],expected=extraction.manifests[stage].files.find((f:any)=>f.path===source.path);assert.deepEqual(source,expected);
}
const duration=(start:string,end:string)=>{const d=(Date.parse(end)-Date.parse(start))/1000;assert(Number.isFinite(d)&&d>=0,'invalid timing');return d;};
const nonnegative=(n:any)=>{assert(typeof n==='number'&&Number.isFinite(n)&&n>=0);return n;};
const lifecycle=status.attempts.map((a:any)=>{
 const rows=old.tasks.filter((t:any)=>t.taskArn===a.taskArn);assert.equal(rows.length,1);const t=rows[0];
 return {attempt:a.id,stage:a.stage,createdToStartedSeconds:duration(t.createdAt,t.startedAt),startedToStoppedSeconds:t.stoppedAt?duration(t.startedAt,t.stoppedAt):null,observedTaskStatus:t.lastStatus,sourceObservedAt:old.at,notBilledOrPureWalkTime:true};
});
const partitionRuntime=[];
for(let i=0;i<2;i++){
 const bundle=extra.documents[`execution/partition-${i}.json`];assert.equal(bundle.partition_index,i);assert.equal(bundle.experiment_id,extraction.campaign);
 const parsed:any={};for(const [name,f]of Object.entries<any>(bundle.files)){
  const bytes=Buffer.from(f.base64,'base64');assert.equal(bytes.toString('base64'),f.base64);assert.equal(contentHash(bytes),f.sha256);parsed[name]=JSON.parse(bytes.toString('utf8'));
 }
 assert.deepEqual(parsed['result.json'],extraction.aggregate.solver_results[i]);
 assert.equal(parsed['manifest.json'].result_sha256,bundle.files['result.json'].sha256);
 const r=parsed['runtime.json'];partitionRuntime.push({partition:i,runnerElapsedSeconds:nonnegative(r.elapsed_seconds),stepsPerSecondIncludingStore:nonnegative(r.steps_per_second),meanStoreBatchCallMilliseconds:nonnegative(r.mean_store_latency_milliseconds),pureWalkSeconds:null});
}
const d=extra.documents,e=d['evaluation/runtime-benchmark.json'],t=d['training/runtime.json'],s=d['selection/runtime.json'];
const parentSeconds=duration(status.executionTiming.start,status.executionTiming.stop);
const times=lifecycle.map((t:any)=>t.createdToStartedSeconds);
const receipt={at:new Date().toISOString(),campaign:extraction.campaign,sourceHashes:hashes,awsCalls:0,awsWrites:0,newRuns:0,
 parentWorkflowSeconds:parentSeconds,lifecycle,startupObservedSeconds:{minimum:Math.min(...times),maximum:Math.max(...times)},
 measuredStageSeconds:{evaluation:nonnegative(e.wall_seconds),trainingAndExport:nonnegative(t.total_training_export_seconds),selection:s.contexts.reduce((sum:number,c:any)=>sum+nonnegative(c.total_seconds),0)},
 partitionRuntime,
 timingLimitations:['Do not add/subtract overlapping or partial timers to manufacture cloud overhead.','Runner elapsed includes queue/store/lease work; not pure arithmetic or time to first collision.','Mean store latency is per batch SubmitAsync call, not per point and not isolated DynamoDB server latency.','Generation/reduction application timers and isolated image-pull/network timings were not captured here.','Last historical reduction task was DEPROVISIONING; no stoppedAt is fabricated.'],
 finance:{observedAt:extra.at,month:extra.month,accountBudget:extra.budgetAssessment.account,devBudget:extra.budgetAssessment.dev,
  reservedMicroUsd:extra.reservedMicroUsd,internalCapMicroUsd:extra.internalCapMicroUsd,internalRemainingMicroUsd:extra.internalRemainingMicroUsd,
  actualRunBillingUsd:null,newRunAuthorized:false,budgetOrLedgerChanged:false},
 step14BComplete:false,pilotExecuted:false};
const target=join(dir,'overhead-analysis.json');assert(!existsSync(target),'preserve existing analysis');
writeFileSync(target,JSON.stringify(receipt,null,2),{flag:'wx'});console.log(JSON.stringify(receipt,null,2));
