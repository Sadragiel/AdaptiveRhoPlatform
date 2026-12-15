import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {collectAdaptiveResult,adaptiveCampaignReport} from '../lib/adaptive-result-collector.js';
import {adaptiveEquationProcess,adaptiveEquationSources,type AdaptiveEquationVerifier} from '../lib/adaptive-equation-process.js';
import {fixture,hash} from './fixtures/adaptive-result.js';

const signal=new AbortController().signal,h=(c:string)=>'sha256:'+c.repeat(64);
async function setup(){
 const f=await fixture(),p={CampaignId:f.d.campaign,Parameters:{EpochId:f.d.epochId},LogicalPartitions:2};
 f.d.planHash=hash(p);f.report.Progress.PlanHash=f.d.planHash;
 const bytes=Buffer.from(JSON.stringify(f.report));f.r.finalObservation={base64:bytes.toString('base64'),sha256:contentHash(bytes)};
 f.r.dispatchHash=hash(f.d);f.expectation={...f.expectation,dispatch:JSON.stringify(f.d),finalObservationHash:contentHash(bytes),resultHash:hash(f.r)};
 const output=Buffer.from(JSON.stringify(f.r)),locator={key:`adaptive/${f.d.campaign}/${f.d.epochId}/results/${f.d.token}/${f.expectation.resultHash.slice(7)}.json`,version:'immutable-v1',sha256:f.expectation.resultHash,bytes:output.length};
 const state:any={SchemaVersion:'14B.adaptive-session.2',Revision:4,LastObservedUnixSeconds:1000,Cancelled:false,
  Campaign:{Boundary:{Plan:p,Pending:null,Stopped:false},Starts:[{Token:f.d.token,Fence:1,PlanHash:f.d.planHash,EpochId:f.d.epochId,Partition:0,TaskStopped:true,Outcome:0,ReservedMicroUsd:100}],Closures:[]},
  Tasks:[{Token:f.d.token,Fence:1,TaskId:f.expectation.taskId}],Results:[]};
 let writes=0,puts=0;const rows=new Map<string,string>();
 const sessions={inspect:async()=>({canonical:JSON.stringify(state)} as any),apply:async(_c:string,cmd:any)=>{
  writes++;assert.equal(cmd.ExpectedRevision,state.Revision);assert.equal(cmd.Operation,'result');state.Revision++;
  state.Campaign.Starts[0].Outcome=1;state.Results.push({Token:cmd.Token,Fence:cmd.Fence,PlanHash:cmd.ExpectedPlanHash,Outcome:1,ArtifactHash:cmd.ArtifactHash});return {} as any;
 }};
 const receipts={read:async(_c:string,t:string)=>rows.get(t)??null,putOnce:async(_c:string,t:string,v:string)=>{puts++;assert.equal(rows.has(t),false);rows.set(t,v);}};
 const verifier:AdaptiveEquationVerifier={sourceHash:h('f'),verify:async()=>({schemaVersion:'14B.adaptive-equation.1',inputHash:f.d.input.sha256,resultHash:f.expectation.resultHash,
  contextId:f.science.context_id,datasetSplit:'train',regime:'bounded-weierstrass-pq4096',equationVerified:true,discreteLog:'203'})};
 const collect=()=>collectAdaptiveResult(sessions,receipts,verifier,f.input,output,f.expectation,locator,signal,()=>1001);
 return {f,output,locator,state,rows,sessions,receipts,verifier,collect,counts:()=>({writes,puts})};
}

test('stopped owner accepts once; duplicate collection adds no event/reserve',async()=>{
 const x=await setup();const first=await x.collect(),second=await x.collect();
 assert.equal(first.receiptHash,second.receiptHash);assert.equal(first.replayed,false);assert.equal(second.replayed,true);
 assert.deepEqual(x.counts(),{writes:1,puts:1});assert.equal(first.receipt.equation.datasetSplit,'train');
 assert.equal(x.state.Campaign.Starts[0].ReservedMicroUsd,100);
});
for(const [label,mutate]of Object.entries<(x:any)=>void>({running:x=>x.state.Campaign.Starts[0].TaskStopped=false,
 failed:x=>x.state.Campaign.Starts[0].Outcome=2,fence:x=>x.state.Campaign.Starts[0].Fence=2,
 foreignTask:x=>x.state.Tasks[0].TaskId+='x',closed:x=>x.state.Campaign.Closures.push({EpochId:'initial',Completed:false}),
 superseded:x=>x.state.Campaign.Starts.push({...x.state.Campaign.Starts[0],Token:'new',Fence:2}),
 publication:x=>x.locator.key+='wrong',unversioned:x=>x.locator.version='null',receiptConflict:x=>x.rows.set(x.f.d.token,'different')})){
 test('collector rejects '+label+' without session mutation',async()=>{const x=await setup();mutate(x);await assert.rejects(x.collect());assert.equal(x.counts().writes,0);});
}
test('independent mathematical failure never writes success or receipt',async()=>{
 const x=await setup();x.verifier.verify=async()=>{throw Error('wrong equation');};await assert.rejects(x.collect(),/wrong equation/);assert.deepEqual(x.counts(),{writes:0,puts:0});
});
test('equation hash/scalar disagreement is rejected',async()=>{
 for(const field of ['resultHash','inputHash','discreteLog','contextId','datasetSplit']){const x=await setup(),real=x.verifier.verify;
  x.verifier.verify=async(...a)=>({...await real(...a),[field]:'wrong'});await assert.rejects(x.collect());assert.equal(x.counts().puts,0);}
});
test('receipt lost acknowledgement reconciles without another put',async()=>{
 const x=await setup(),real=x.receipts.putOnce;x.receipts.putOnce=async(...a)=>{await real(...a);throw Error('lost reply');};
 await x.collect();assert.deepEqual(x.counts(),{puts:1,writes:1});
});
test('receipt failure before commit leaves session unresolved',async()=>{
 const x=await setup();x.receipts.putOnce=async()=>{throw Error('network');};await assert.rejects(x.collect(),/network/);assert.equal(x.counts().writes,0);
});
test('result commit lost acknowledgement reconciles; uncommitted result is never retried',async()=>{
 const x=await setup(),real=x.sessions.apply;x.sessions.apply=async(...a)=>{await real(...a);throw Error('lost reply');};
 await x.collect();assert.equal(x.counts().writes,1);
 const y=await setup();let calls=0;y.sessions.apply=async()=>{calls++;throw Error('no commit');};await assert.rejects(y.collect(),/no commit/);
 assert.equal(calls,1);assert.equal(y.state.Campaign.Starts[0].Outcome,0);assert.equal(y.rows.size,1); // Orphan != accepted.
});
test('concurrent supersession during mathematics fails closed',async()=>{
 const x=await setup(),real=x.verifier.verify;x.verifier.verify=async(...a)=>{x.state.Campaign.Starts[0].Outcome=2;return real(...a);};
 await assert.rejects(x.collect());assert.equal(x.counts().writes,0);
});
test('AccessDenied must propagate even if an identical write became visible',async()=>{
 const x=await setup(),real=x.receipts.putOnce;x.receipts.putOnce=async(...a)=>{await real(...a);throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};
 await assert.rejects(x.collect(),/denied/);assert.equal(x.counts().writes,0);
});
test('campaign report retains failed/replaced attempts and aborted epochs without refund',async()=>{
 const x=await setup();await x.collect();const s=x.state,t=s.Campaign.Starts[0];
 // A historical failed attempt, not a missing/filtered partition.
 const failed={...t,Token:'00000000-0000-0000-0000-000000000009',EpochId:'old',PlanHash:h('9'),Outcome:2};
 s.Campaign.Starts.unshift(failed);s.Results.push({Token:failed.Token,Fence:1,PlanHash:failed.PlanHash,Outcome:2,ArtifactHash:h('8')});
 s.Tasks.push({Token:failed.Token,Fence:1,TaskId:'historical-task'});
 s.Campaign.Closures=[{EpochId:'old',Completed:false,Reason:'failed'},{EpochId:'initial',Completed:false,Reason:'cancelled'}];s.Cancelled=true;
 const report=adaptiveCampaignReport(JSON.stringify(s),x.rows);assert.equal(report.status,'aborted');assert.equal(report.attempts.length,2);
 assert.equal(report.reservedMicroUsd,200);assert.equal(report.reservationIsBilledCost,false);assert.equal(report.epochs.length,2);
 assert.equal(report.attempts[0].acceptance,null);assert.equal(report.attempts[1].acceptance?.equation.discreteLog,'203');
 s.Campaign.Closures[1].Completed=true;assert.throws(()=>adaptiveCampaignReport(JSON.stringify(s),x.rows),/closure/);
});
test('report rejects active/unresolved/orphan/corrupt receipt histories',async()=>{
 const x=await setup();await assert.rejects(Promise.resolve().then(()=>adaptiveCampaignReport(JSON.stringify(x.state),x.rows)));
 await x.collect();x.state.Campaign.Closures=[{EpochId:'initial',Completed:false,Reason:'bounded'}];
 const canonical=JSON.stringify(x.state);assert.throws(()=>adaptiveCampaignReport(canonical,new Map()),/receipts/);
 x.rows.set(x.f.d.token,'{}');assert.throws(()=>adaptiveCampaignReport(canonical,x.rows),/referenced/);
});
test('actual isolated Python validator accepts correct equation and rejects source-pin mismatch',async()=>{
 const f=await fixture(),root=resolve('../python'),pins:Record<string,string>={};
 for(const name of adaptiveEquationSources)pins[name]=contentHash(await readFile(join(root,name)));
 const python=resolve(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python');
 const verifier=adaptiveEquationProcess({python,root,pins});
 const result=await verifier.verify(f.input,Buffer.from(JSON.stringify(f.r)),signal);
 assert.equal(result.equationVerified,true);assert.equal(result.discreteLog,'203');assert.equal(result.datasetSplit,'train');
 const bad=adaptiveEquationProcess({python,root,pins:{...pins,[adaptiveEquationSources[0]]:h('0')}});
 await assert.rejects(bad.verify(f.input,Buffer.from(JSON.stringify(f.r)),signal),/pin mismatch/);
});
