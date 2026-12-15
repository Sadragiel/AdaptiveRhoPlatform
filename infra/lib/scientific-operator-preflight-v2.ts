import assert from 'node:assert/strict';
import {inspectScientificOperatorPlanV2,scientificOperatorPhasesV2,type ScientificOperatorPlanV2,type ScientificOperatorPhaseV2} from './scientific-operator-sequence-v2.js';
import {inspectScientificBudgetEvidenceV2,inspectScientificCycleCostV2} from './scientific-budget-evidence-v2.js';
import {scientificRunCostV2} from './scientific-run-cost-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {monthlyExecutionCap} from './execution-envelope.js';
import {inspectPilotFinancialHeadroomV2,pilotBudgetNamesV2,type PilotExposureV2} from './scientific-pilot-financial-gate-v2.js';
export type OperatorReadV2=(args:string[])=>Promise<any>;
/** Phase-aware dynamic gate. Deployment/stop permissions are inspected by the
 * injected concrete port, never by a caller-provided boolean. Reads sequential:
 * first error stops; no mutation, fallback identity, or automatic acknowledgement. */
export function scientificOperatorPreflightV2(read:OperatorReadV2,
 inspectDeployment:(plan:ScientificOperatorPlanV2)=>Promise<void>,
 verify:(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2)=>Promise<void>,
 costEvidence:unknown,clock=()=>Math.floor(Date.now()/1000),
 costReviewer:(budget:ScientificOperatorPlanV2['budget'],now:number)=>any=scientificRunCostV2,
 postRegistrationReservationMicroUsd=0,pilotExposure?:PilotExposureV2,diagnosePilotLedgerOnly=false){
 return async(p:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2)=>{
  assert(Number.isSafeInteger(postRegistrationReservationMicroUsd)&&postRegistrationReservationMicroUsd>=0&&
   postRegistrationReservationMicroUsd<=1_000_000,'invalid post-registration reservation');
  const review=inspectScientificOperatorPlanV2(p,clock()),g=p.budget.launch,account=g.controllerArn.split(':')[4];
  const index=scientificOperatorPhasesV2.indexOf(phase);assert(index>=0);
  assert.equal(contentHash(Buffer.from(JSON.stringify(costEvidence))),p.reviewedCostEvidenceHash,'cost evidence hash mismatch');
  assert.deepEqual(costEvidence,costReviewer(p.budget,clock()),'cost evidence content mismatch');
  const id=await read(['sts','get-caller-identity']);assert.equal(id.Account,account);
  assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const pilot=p.budget.envelope.pilotTiming?.version==='14B.pilot-timing.3';
  assert.equal(pilot,!!pilotExposure,'guarded scientific pilot requires bounded financial evidence');
  let pilotFinance:ReturnType<typeof inspectPilotFinancialHeadroomV2>|undefined;
  if(pilotExposure){
   assert.equal(postRegistrationReservationMicroUsd,0,'guarded pilot has no separate child reservation');
   const budget=async(name:string)=>read(['budgets','describe-budget','--account-id',account,'--budget-name',name]);
   const [accountBudget,devBudget,dailyBudget]=await Promise.all([
    budget(pilotBudgetNamesV2.account),budget(pilotBudgetNamesV2.dev),budget(pilotBudgetNamesV2.daily),
   ]);
   pilotFinance=inspectPilotFinancialHeadroomV2({accountId:account,now:clock(),exposure:pilotExposure,
    reservationMicroUsd:review.budget.campaignReservedMicroUsd,budgets:{account:accountBudget,dev:devBudget,daily:dailyBudget}});
  }
  await inspectDeployment(p);
  for(const status of ['RUNNING','PENDING']){
   const r=await read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);
   assert.deepEqual(r.taskArns,[],'cluster is not idle');assert(!r.nextToken,`cluster ${status} listing is paginated`);
  }
  for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion']){
   const r=await read(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']);
   assert.deepEqual(r.executions,[],'workflow not idle');assert(!r.nextToken,`workflow ${suffix} RUNNING listing is paginated`);
  }
  const get=async(pk:string,sk:string)=>{
   const r=await read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read','--query','{Item: Item}']);return r.Item;
  };
  const num=(v:any)=>{assert.match(v?.N??'',/^\d+$/);const n=Number(v.N);assert(Number.isSafeInteger(n));return n;};
  const monthly=await get('MONTH#'+new Date(clock()*1000).toISOString().slice(0,7),'EXECUTION_RESERVATIONS');
  const reserved=monthly?num(monthly.reserved_micro_usd):0;
  const monthlyCap=monthly?.cap_micro_usd?monthlyExecutionCap(num(monthly.cap_micro_usd)):monthlyExecutionCap(undefined);
  const registrationReservation=phase==='register'?review.budget.campaignReservedMicroUsd:0;
  const requiredLedgerCap=reserved+registrationReservation+postRegistrationReservationMicroUsd;
  if(diagnosePilotLedgerOnly){
   assert(pilotFinance&&phase==='register','ledger diagnosis is scoped to read-only pilot registration readiness');
  }else assert(requiredLedgerCap<=monthlyCap,'monthly admission exhausted');
  const global=await get('EXECUTION_GLOBAL','CAPACITY');assert.equal(num(global?.active),0);
  const watchdog=await get('WATCHDOG','HEALTH'),last=num(watchdog?.last_success),watchdogObservedAt=clock();
  // EventBridge runs once per minute and a full deployment/network preflight
  // can cross the next delivery boundary. Keep a bounded three-minute
  // operator admission grace; runtime task admission retains its stricter
  // 90-second transactional watchdog checks.
  assert(last<=watchdogObservedAt+30&&watchdogObservedAt-last<=180,'watchdog stale');
  const keys=[['SCIENTIFIC_CAMPAIGN','STATE'],['ADMISSION','STATE'],['SCIENTIFIC_VALIDATOR_GRANT','VALIDATOR_GRANT'],['SCIENTIFIC_OBSERVER_GRANT','OBSERVER_GRANT'],['SCIENTIFIC_LAUNCH_GRANT','LAUNCH_GRANT']];
  const expected=index===0?0:index===1?2:index===2?4:5;
  for(const [i,[prefix,sk]]of keys.entries()){
   const item=await get(prefix+'#'+g.campaignId,sk);assert.equal(!!item,i<expected,'phase-specific campaign/grant presence mismatch');
  }
  if(index>0)await verify(p,scientificOperatorPhasesV2[index-1]);
  if(pilotFinance){
   inspectScientificOperatorPlanV2(p,clock());
   return {phase,checkedAt:clock(),...pilotFinance,
    accountBufferedMicroUsd:pilotFinance.projected.account,devBufferedMicroUsd:pilotFinance.projected.dev,
    taskTotalMicroUsd:pilotFinance.projected.task,monthlyReservedMicroUsd:reserved,
    monthlyCapMicroUsd:monthlyCap,newAdmissionMicroUsd:registrationReservation,
    ...(diagnosePilotLedgerOnly?{requiredLedgerCapMicroUsd:requiredLedgerCap,ledgerBlocking:requiredLedgerCap>monthlyCap}:{})};
  }
  const budget=await read(['budgets','describe-budget','--account-id',account,'--budget-name','AdaptiveRhoPlatform-Monthly-20USD']);
  const estimate=costReviewer(p.budget,clock());
  const devRaw=await read(['budgets','describe-budget','--account-id',account,'--budget-name','adaptive-rho-dev-monthly-5usd']);
  const assessed=estimate.cycleCostReview?inspectScientificCycleCostV2(estimate.cycleCostReview,budget,devRaw,g.campaignId,
   clock(),review.budget.campaignReservedMicroUsd+postRegistrationReservationMicroUsd):undefined;
  const a=assessed?.account??inspectScientificBudgetEvidenceV2(budget,'account',clock(),estimate.budgetEvidenceMaximumAgeSeconds);
  const dev=assessed?.dev??inspectScientificBudgetEvidenceV2(devRaw,'dev',clock(),estimate.budgetEvidenceMaximumAgeSeconds);
  // The DynamoDB ledger independently caps all historical and current
  // reservations. AWS Budgets may already include spend from those same
  // reservations, so adding the full ledger total here double-counts it and
  // eventually makes every later campaign impossible. Budget evidence gates
  // live/forecast spend plus only the admission being considered now.
  const admission=reserved+registrationReservation+postRegistrationReservationMicroUsd;
  const newAdmission=registrationReservation+postRegistrationReservationMicroUsd;
  const accountBufferedMicroUsd=assessed?.accountBufferedMicroUsd??(Math.max(a.actualMicroUsd,a.forecastMicroUsd??a.actualMicroUsd)+newAdmission
   +estimate.monthlyBackgroundAllowanceMicroUsd+estimate.monthlyTaxAndUncertaintyAllowanceMicroUsd);
  const devBufferedMicroUsd=assessed?.devBufferedMicroUsd??(Math.max(dev.actualMicroUsd,dev.forecastMicroUsd??dev.actualMicroUsd)+newAdmission);
  assert(accountBufferedMicroUsd<=a.limitMicroUsd,'account budget margin insufficient');
  assert(assessed?devBufferedMicroUsd<=dev.limitMicroUsd:devBufferedMicroUsd<dev.limitMicroUsd,'dev budget margin insufficient');
  inspectScientificOperatorPlanV2(p,clock());
  return {checkedAt:clock(),phase,accountBudget:a,devBudget:dev,monthlyReservedMicroUsd:reserved,
   newAdmissionMicroUsd:newAdmission,postRegistrationReservationMicroUsd,
   accountBufferedMicroUsd,...(assessed?{devBufferedMicroUsd,taskTotalMicroUsd:assessed.taskTotalMicroUsd}:{}),
   readOnly:true,launchAuthorized:false};
 };
}
