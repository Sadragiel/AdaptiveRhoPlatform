import {GetCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {isDeepStrictEqual} from 'node:util';
import {DescribeExecutionCommand,type SFNClient} from '@aws-sdk/client-sfn';
import {contentHash} from './cloud-worker-contract.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {monthlyExecutionCap} from './execution-envelope.js';
import {allocateValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {allocateObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {priceLaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {identifyScientificOperatorPlanV2,type ScientificOperatorPlanV2,type ScientificOperatorPhaseV2} from './scientific-operator-sequence-v2.js';
import {reviewScientificBudgetCompositionV2} from './scientific-budget-composition-v2.js';
const table='adaptive-rho-dev-control-metadata';
const digest=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const same=isDeepStrictEqual;
const maxStepFunctionsClockLeadSeconds=3;
/** Exact read-only post-write verification. Does not acknowledge a journal,
 * repair records, initiate work or certify deployment/cost readiness. Supplied
 * clients MUST be regional/no-retry; constructing this adapter performs no IO. */
export function scientificOperatorVerificationV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient},signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const store=new ScientificCampaignStoreV2(clients.ddb,table,clock);
 const get=async(pk:string,sk:string)=>(await clients.ddb.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}),{abortSignal:signal})).Item;
 return async(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2)=>{
  signal.throwIfAborted();
  if(!['register','fund-validator-observer','fund-launch','start-parent'].includes(phase))throw Error('invalid verification phase');
  for(const c of [clients.ddb,clients.sfn])if(await c.config.region()!=='us-east-1'||await c.config.maxAttempts()!==1)throw Error('verification requires regional no-retry clients');
  const now=clock(),review=identifyScientificOperatorPlanV2(plan),b=review.plan.budget,g=b.launch;
  const before=await store.inspect(g.campaignId),r=before.registration;
  // Recompute historical arithmetic at the durable registration timestamp,
  // not a substituted current clock. Only mutation admission uses today's window.
  const budget=reviewScientificBudgetCompositionV2({...b,now:r.registeredAt});
  if(r.configurationHash!==g.configurationHash||r.deadline!==g.deadline||!same(r.envelope,b.envelope)||!same(r.rates,b.rates)
   ||r.registeredAt>now||before.state.cancelled||before.state.reservedMicroUsd!==budget.campaignReservedMicroUsd)throw Error('operator registration differs from approved plan');
  const admission=await get(`ADMISSION#${g.campaignId}`,'STATE');
  if(admission?.kind!=='SCIENTIFIC_CAMPAIGN_V2'||admission.registration_hash!==digest(r))throw Error('operator admission identity mismatch');
  const month=await get(`MONTH#${r.month}`,'EXECUTION_RESERVATIONS');
  const cap=monthlyExecutionCap(month?.cap_micro_usd);
  if(!Number.isSafeInteger(month?.reserved_micro_usd)||month!.reserved_micro_usd<before.state.reservedMicroUsd||month!.reserved_micro_usd>cap)throw Error('monthly reservation inconsistent');
  // The shared monthly total can include other campaigns; never infer an exact
  // delta or refund from this read. Atomic admission identity prevents replay.
  if(phase!=='register'){
   const va=allocateValidatorBudgetV2(b.validator,b.envelope.overheadMicroUsd,g.deadline),vh=digest([g.campaignId,g.configurationHash,va.planHash]);
   const validator=await get(`SCIENTIFIC_VALIDATOR_GRANT#${g.campaignId}`,'VALIDATOR_GRANT');
   if(!validator||validator.funded!==true||validator.cancelled!==false||validator.slots!==6||validator.configuration_hash!==g.configurationHash
    ||validator.deadline!==g.deadline||validator.grant_hash!==vh||!same(validator.plan,b.validator)||!same(validator.allocation,va))throw Error('validator grant differs from approved plan');
   const available=b.validator.otherOverheadMicroUsd-b.remainingServicesMicroUsd;
   if(available!==b.observerAvailableMicroUsd)throw Error('observer allocation mismatch');
   const oa=allocateObserverBudgetV2(g.observerPlan,available,g.deadline),observer=await get(`SCIENTIFIC_OBSERVER_GRANT#${g.campaignId}`,'OBSERVER_GRANT');
   if(!observer||observer.version!=='14B.observer-grant.2'||observer.funded!==true||observer.cancelled!==false||observer.configuration_hash!==g.configurationHash
    ||observer.deadline!==g.deadline||observer.validator_grant_hash!==vh||observer.plan_hash!==oa.planHash||observer.reserved_micro_usd!==oa.reservedMicroUsd
    ||observer.available_micro_usd!==available||observer.remaining_services_micro_usd!==b.remainingServicesMicroUsd||!same(observer.plan,g.observerPlan)||!same(observer.allocation,oa))throw Error('observer grant differs from approved plan');
   if(phase!=='fund-validator-observer'){
    const la=priceLaunchAdmissionV2(g),launch=await get(`SCIENTIFIC_LAUNCH_GRANT#${g.campaignId}`,'LAUNCH_GRANT');
    if(!launch||launch.version!=='14B.launch-grant.1'||launch.funded!==true||launch.cancelled!==false||launch.canonical!==la.canonical||launch.digest!==la.digest
     ||launch.reserved_micro_usd!==la.reservedMicroUsd||launch.observer_hash!==oa.planHash)throw Error('launch grant differs from approved plan');
   }
  }
  if(phase==='start-parent'){
   const execution=await clients.sfn.send(new DescribeExecutionCommand({executionArn:review.executionArn}),{abortSignal:signal});
   const startedAt=execution.startDate?.getTime()??NaN;
   // The provider reports milliseconds while the operator uses an epoch-second clock.
   // A small provider clock lead cannot invalidate an exact running execution.
   if(execution.executionArn!==review.executionArn||execution.stateMachineArn!==review.stateMachineArn||execution.name!==plan.executionName
    ||execution.input!==review.input||!['RUNNING','SUCCEEDED'].includes(execution.status??'')||!Number.isSafeInteger(startedAt)
    ||startedAt<r.registeredAt*1000||startedAt>=g.deadline*1000
    ||Math.floor(startedAt/1000)>clock()+maxStepFunctionsClockLeadSeconds)throw Error('parent execution unconfirmed or failed; reconcile');
   // Begin may not have executed yet. Binding is checked in later acceptance,
   // never inserted here to make immediate post-start verification pass.
  }
  const after=await store.inspect(g.campaignId);
  if(after.canonical!==before.canonical||after.digest!==before.digest||after.revision!==before.revision)throw Error('campaign changed during verification; reconcile');
  signal.throwIfAborted();identifyScientificOperatorPlanV2(plan);
 };
}
