import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {executeScientificOperatorSequenceV2,inspectScientificOperatorPlanV2,scientificOperatorMinimumRemainingV2,scientificOperatorPhasesV2,type ScientificOperatorPlanV2,type ScientificOperatorPortsV2} from '../lib/scientific-operator-sequence-v2.js';
import {ScientificOperatorFileJournalV2} from '../scripts/support/scientific-operator-journal-v2.js';
import {scientificOperatorMutationsV2} from '../lib/scientific-operator-mutations-v2.js';
function plan():ScientificOperatorPlanV2{
 const launch=launchFixtureV2().grant;launch.deadline=20000;launch.rateExpiry=50000;launch.observerPlan.rateId=launch.rateId;launch.observerPlan.rateValidUntil=50000;launch.otherServicesMicroUsd=450000;
 return {schema:'14B.operator-plan.1',executionName:'fixture',reviewedCostEvidenceHash:'sha256:'+'c'.repeat(64),reviewedDeploymentEvidenceHash:'sha256:'+'d'.repeat(64),budget:{launch,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000,
 rates:{id:launch.rateId,validUntilEpochSeconds:50000,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2},
 envelope:{version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,overheadMicroUsd:900000,maximumMicroUsd:1000000,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:'sha256:'+'a'.repeat(64),taskDeadlineSeconds:420}])) as any},
 validator:{functionArn:launch.controllerArn.replace('controller','validator'),codeHash:'sha256:'+'b'.repeat(64),scopeHash:'sha256:'+'c'.repeat(64),memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:launch.rateId,rateValidUntil:50000,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:850000,
 finalizer:{functionArn:launch.controllerArn.replace('controller:1','finalizer:2'),memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,workerWindowSeconds:510,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}}}};
}
async function fixture(){const p=plan(),hash=inspectScientificOperatorPlanV2(p,100).planHash,dir=await mkdtemp(join(tmpdir(),'rho-operator-'));const journal=()=>new ScientificOperatorFileJournalV2(dir,p.budget.launch.campaignId,hash);return {p,hash,dir,journal};}
test('ordered four-phase local composition never pre-binds the parent; restart never repeats acknowledged writes',async()=>{
 const f=await fixture(),writes:string[]=[],checks:string[]=[];
 const ports:ScientificOperatorPortsV2={preflight:async(_,s)=>{checks.push(s);},mutate:async(_,s)=>{assert.equal(await f.journal().status(s),'pending');writes.push(s);},verify:async()=>{}};
 const r=await executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>100);
 assert.deepEqual(writes,[...scientificOperatorPhasesV2]);assert.deepEqual(checks,writes);assert.equal(r.scientificResultsVerified,false);
 await executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>101);assert.equal(writes.length,4);
 const bytes=await readFile(join(f.dir,`${f.p.budget.launch.campaignId}.start-parent.intent.json`),'utf8');assert(!bytes.includes('000000000000'));
});
test('lost response at every mutation fences all further writes on a fresh journal instance',async()=>{
 for(const lost of scientificOperatorPhasesV2){const f=await fixture(),writes:string[]=[];
 const ports:ScientificOperatorPortsV2={preflight:async()=>{},mutate:async(_,s)=>{writes.push(s);if(s===lost)throw Error('lost committed response');},verify:async()=>{}};
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>100),/lost/);
 const count=writes.length;await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>101),/reconciliation/);assert.equal(writes.length,count);
 }});
test('failed verification and failed cost preflight cannot continue to start',async()=>{
 for(const failure of ['preflight','verify']){const f=await fixture();let writes=0;
 const ports:ScientificOperatorPortsV2={preflight:async()=>{if(failure==='preflight')throw Error('cost not closed');},mutate:async()=>{writes++;},verify:async()=>{throw Error('unconfirmed');}};
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>100));assert.equal(writes,failure==='preflight'?0:1);
 }});
test('wrong approval, stale deadline and misbound journal are rejected before any ports',async()=>{
 const f=await fixture();let calls=0;const call=async()=>{calls++;};const ports={preflight:call,mutate:call,verify:call};
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,'wrong',f.journal(),ports,()=>100));
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>19000));
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,new ScientificOperatorFileJournalV2(f.dir,'v2-other',f.hash),ports,()=>100));assert.equal(calls,0);
});

test('technical E2E uses the exact 3000-second paid-mutation admission margin',()=>{
 assert.equal(scientificOperatorMinimumRemainingV2('v2-adaptive-e2e-20261109150000'),3000);
 assert.equal(scientificOperatorMinimumRemainingV2('v2-adaptive-acceptance-20260917'),1800);
 assert.equal(scientificOperatorMinimumRemainingV2('v2-research-campaign'),7200);
});
test('corrupt intents fail closed and atomic creation allows exactly one concurrent claim',async()=>{
 const f=await fixture(),results=await Promise.allSettled(Array.from({length:8},()=>f.journal().claim('register',100)));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const g=await fixture();await writeFile(join(g.dir,`${g.p.budget.launch.campaignId}.register.intent.json`),'\0',{flag:'wx'});
 await assert.rejects(g.journal().status('register'),/uncertain/);
 await assert.rejects(g.journal().claim('start-parent',100),/uncertain/);
 const fresh=await fixture();await assert.rejects(fresh.journal().claim('start-parent',100),/prior/);
});
test('real mutation adapter maps existing funding APIs and one exact parent start, never bindWorkflow',async()=>{
 const p=plan(),review=inspectScientificOperatorPlanV2(p,100),calls:any[]=[];
 const config={region:async()=> 'us-east-1',maxAttempts:async()=>1};
 const sfn:any={config,send:async(c:any)=>{calls.push(['start',c.input]);return {executionArn:review.executionArn};}};
 const store:any={register:async(...a:any[])=>{calls.push(['register',...a]);},fundValidatorGrant:async(...a:any[])=>{calls.push(['fund',...a]);},bindWorkflow:async()=>{throw Error('duplicate binding prohibited');}};
 const mutate=scientificOperatorMutationsV2({ddb:{config} as any,sfn},new AbortController().signal,()=>100,{store,fundLaunch:(async(...a:any[])=>{calls.push(['launch',a[2]]);}) as any});
 for(const phase of scientificOperatorPhasesV2)await mutate(p,phase);
 assert.deepEqual(calls.map(x=>x[0]),['register','fund','launch','start']);
 assert.equal(calls[0][5],p.budget.launch.deadline);
 assert.deepEqual(calls[1][4],{plan:p.budget.launch.observerPlan,remainingServicesMicroUsd:650000});
 assert.deepEqual(calls[3][1],{stateMachineArn:review.stateMachineArn,name:'fixture',input:review.input});
});
test('operator call-bound guard prevents a mutation before its store or SDK call',async()=>{
 const p=plan(),config={region:async()=> 'us-east-1',maxAttempts:async()=>1};let writes=0,guards=0;
 const store:any={register:async()=>{writes++;},fundValidatorGrant:async()=>{writes++;}};
 const mutate=scientificOperatorMutationsV2({ddb:{config} as any,sfn:{config,send:async()=>{writes++;return {};}} as any},
  new AbortController().signal,()=>100,{store,fundLaunch:(async()=>{writes++;}) as any},()=>{guards++;throw Error('window exhausted');});
 await assert.rejects(()=>mutate(p,'register'),/window exhausted/);assert.equal(guards,1);assert.equal(writes,0);
});
test('expired preflight and non-prefix journal cannot cause earlier missing operations to run',async()=>{
 const f=await fixture();let now=100,writes=0;
 const ports:ScientificOperatorPortsV2={preflight:async()=>{now=19000;},mutate:async()=>{writes++;},verify:async()=>{}};
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,f.journal(),ports,()=>now));assert.equal(writes,0);assert.equal(await f.journal().status('register'),'absent');
 const wrong={campaign:f.p.budget.launch.campaignId,planHash:f.hash,status:async(s:string)=>s==='start-parent'?'verified' as const:'absent' as const,claim:async()=>{throw Error('must not claim');},acknowledge:async()=>{}};
 await assert.rejects(executeScientificOperatorSequenceV2(f.p,f.hash,wrong,ports,()=>100),/non-prefix/);assert.equal(writes,0);
});
