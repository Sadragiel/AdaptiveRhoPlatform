import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {scientificOperatorPreflightV2} from '../lib/scientific-operator-preflight-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificOperatorPhasesV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
function fixture(index=0,postRegistrationReservationMicroUsd=0){
 const c=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 const now=c.grant.deadline-72000,b={envelope:c.envelope,rates:c.rates,validator:c.validator,launch:c.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000};
 const cost=scientificRunCostV2(b,now),p:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:'offline-preflight-fixture',budget:b,reviewedCostEvidenceHash:contentHash(Buffer.from(JSON.stringify(cost))),reviewedDeploymentEvidenceHash:'sha256:'+'d'.repeat(64)};
 const calls:string[]=[],verified:string[]=[],keys=['SCIENTIFIC_CAMPAIGN','ADMISSION','SCIENTIFIC_VALIDATOR_GRANT','SCIENTIFIC_OBSERVER_GRANT','SCIENTIFIC_LAUNCH_GRANT'];
 let stale=false,denied=false,drift=false,overspend=false,watchdog=false,presence=false,raisedCap=false;
 const read=async(args:string[])=>{
  const op=args.slice(0,2).join(':');calls.push(op);if(denied&&op==='ecs:list-tasks')throw Error('AccessDenied');
  if(op==='sts:get-caller-identity')return {Account:'000000000000',Arn:'arn:aws:sts::000000000000:assumed-role/AdaptiveRhoPlatformDeploymentRole/test'};
  if(op==='ecs:list-tasks')return {taskArns:[]};if(op==='stepfunctions:list-executions')return {executions:[]};
  if(op==='dynamodb:get-item'){
   const k=JSON.parse(args[args.indexOf('--key')+1]),prefix=k.pk.S.split('#')[0];
   if(prefix==='MONTH')return {Item:{reserved_micro_usd:{N:overspend?'4000000':raisedCap?'3971520':'1051200'},...(raisedCap?{cap_micro_usd:{N:'8000000'}}:{})}};
   if(prefix==='EXECUTION_GLOBAL')return {Item:{active:{N:'0'}}};
   if(prefix==='WATCHDOG')return {Item:{last_success:{N:String(now-(watchdog?190:10))}}};
   const required=[0,2,4,5][index];return {Item:keys.indexOf(prefix)<required||presence?{pk:k.pk}:null};
  }
  assert.equal(op,'budgets:describe-budget');const name=args[args.indexOf('--budget-name')+1],dev=name.startsWith('adaptive');
  return {Budget:{BudgetName:name,BudgetType:'COST',TimeUnit:'MONTHLY',BudgetLimit:{Unit:'USD',Amount:dev?'15':'20'},
   CalculatedSpend:{ActualSpend:{Unit:'USD',Amount:'0.15'},ForecastedSpend:{Unit:'USD',Amount:overspend?'19':'0.20'}},
   LastUpdatedTime:new Date((now-(stale?86401:60))*1000).toISOString(),
   TimePeriod:{Start:new Date((now-86400)*1000).toISOString(),End:new Date((now+86400)*1000).toISOString()},
   CostFilters:dev?{TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']}:{} }};
 };
 const run=()=>scientificOperatorPreflightV2(read,async()=>{calls.push('deployment');if(drift)throw Error('drift');},async(_p,phase)=>{verified.push(phase);},cost,()=>now,scientificRunCostV2,postRegistrationReservationMicroUsd)(p,scientificOperatorPhasesV2[index]);
 return {p,cost,calls,verified,run,now,stale:()=>stale=true,denied:()=>denied=true,drift:()=>drift=true,overspend:()=>overspend=true,watchdog:()=>watchdog=true,presence:()=>presence=true,raisedCap:()=>raisedCap=true};
}
test('fixed smoke estimate fits existing reserve without double counting or claiming hard cap',()=>{
 const f=fixture();assert(f.cost.estimatedMicroUsd<f.cost.reservedMicroUsd);assert.equal(f.cost.reservedMicroUsd,973440);
 assert(f.cost.otherServicesMicroUsd<450000);assert(f.cost.derived.s3Gets<200000);assert(f.cost.derived.s3Puts<8000);
 assert(f.cost.assumptions.some(s=>s.includes('not enforced')));assert.equal(f.cost.invoiceCeilingGuaranteed,false);assert.equal(f.cost.launchAuthorized,false);
 assert.equal(f.cost.estimatedMicroUsd,f.cost.lines.reduce((n,l)=>n+l.microUsd,0));
 const changed=structuredClone(f.p.budget);changed.envelope.stages.training.taskDeadlineSeconds=419;assert.throws(()=>scientificRunCostV2(changed,f.now));
});
test('all four preflight phases require only their already-written records',async()=>{
 for(let i=0;i<4;i++){const f=fixture(i);await f.run();assert.deepEqual(f.verified,i?[scientificOperatorPhasesV2[i-1]]:[]);
  assert(f.calls.every(c=>!/(put|update|start|invoke)/i.test(c)));}
});
test('current-month cap override is read from the ledger row',async()=>{
 const f=fixture();f.raisedCap();await f.run();
});
test('adaptive child reservation must fit the ledger together with parent registration',async()=>{
 const blocked=fixture(0,167000);blocked.overspend();
 await assert.rejects(blocked.run(),/monthly admission exhausted/);
 const allowed=fixture(0,167000);allowed.raisedCap();await allowed.run();
});
test('historical ledger reservations are not double-counted against delayed AWS spend',async()=>{
 const f=fixture();f.raisedCap();const gate=await f.run();
 assert.equal(gate.monthlyReservedMicroUsd,3971520);
 assert.equal(gate.newAdmissionMicroUsd,973440);
 assert.equal(gate.accountBufferedMicroUsd,11173440);
});
test('first API denial stops subsequent reads and never switches identity',async()=>{
 const f=fixture();f.denied();await assert.rejects(f.run(),/AccessDenied/);assert.deepEqual(f.calls,['sts:get-caller-identity','deployment','ecs:list-tasks']);
});
test('stale budget, deployment drift, watchdog lapse, overspend and unexpected records refuse readiness',async()=>{
 for(const kind of ['stale','drift','watchdog','overspend','presence'] as const){const f=fixture();f[kind]();await assert.rejects(f.run());}
});
test('tampered cost evidence is rejected before any API call',async()=>{
 const f=fixture();f.cost.estimatedMicroUsd--;await assert.rejects(f.run(),/cost evidence/);assert.equal(f.calls.length,0);
});
