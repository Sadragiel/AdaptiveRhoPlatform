import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {StartExecutionCommand,type SFNClient} from '@aws-sdk/client-sfn';
import {contentHash} from './cloud-worker-contract.js';
import {readObserverTimingV2} from './scientific-observer-timing-v2.js';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import type {ObserverRequestV2} from './scientific-observer-handler-v2.js';
import {loadObserverGrantV2} from './scientific-observer-grant-v2.js';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from './scientific-observer-budget-v2.js';
const table='adaptive-rho-dev-control-metadata';
export interface LaunchAdmissionV2 {campaignId:string;configurationHash:string;controllerArn:string;workflowArn:string;
 plan:{key:string;version:string;sha256:string;bytes:number};deadline:number;rateExpiry:number;rateId:string;
 microUsdPerGiBSecond:number;microUsdPerRequest:number;microUsdPerTransition:number;otherServicesMicroUsd:number;observerPlan:ObserverBudgetV2;}
export function priceLaunchAdmissionV2(p:LaunchAdmissionV2){
 if(!p||Object.keys(p).sort().join(',')!=='campaignId,configurationHash,controllerArn,deadline,microUsdPerGiBSecond,microUsdPerRequest,microUsdPerTransition,observerPlan,otherServicesMicroUsd,plan,rateExpiry,rateId,workflowArn'
  ||!p.plan||Object.keys(p.plan).sort().join(',')!=='bytes,key,sha256,version')throw Error('invalid launch grant fields');
 const fn=/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-scientific-controller:[1-9][0-9]*$/.exec(p.controllerArn);
 const workflow=/^arn:aws:states:us-east-1:([0-9]{12}):stateMachine:adaptive-rho-dev-scientific-launch:([1-9][0-9]*)$/.exec(p.workflowArn);
 if(!fn||!workflow||workflow[1]!==fn[1]
  ||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.campaignId)||!/^sha256:[a-f0-9]{64}$/.test(p.configurationHash)
  ||!/^sha256:[a-f0-9]{64}$/.test(p.plan.sha256)||p.plan.key!==`scientific-v2/launch-plans/${p.campaignId}/${p.plan.sha256.slice(7)}.json`
  ||typeof p.plan.version!=='string'||!p.plan.version||p.plan.version==='null'||p.plan.version.length>1024||/[\x00-\x1f\x7f]/.test(p.plan.version))throw Error('invalid launch funding identity');
 for(const n of [p.deadline,p.rateExpiry,p.plan.bytes,p.microUsdPerGiBSecond,p.microUsdPerRequest,p.microUsdPerTransition,p.otherServicesMicroUsd])if(!Number.isSafeInteger(n)||n<1)throw Error('invalid launch funding bound');
 if(p.plan.bytes>262144||p.rateExpiry<p.deadline||! /^[A-Za-z0-9._-]{1,128}$/.test(p.rateId))throw Error('invalid launch rate/size');
 if(!p.observerPlan||p.observerPlan.functionArn?.split(':')[4]!==fn[1])throw Error('invalid launch observer pins');
 allocateObserverBudgetV2(p.observerPlan,1000000,p.deadline);
 // 7 launch calls + at most48 execution collector calls; 2GiB/30s+30s init.
 // Generous transition allowance covers six initializations, failures and polls.
 const calls=55,transitions=300,reservedMicroUsd=calls*(120*p.microUsdPerGiBSecond+p.microUsdPerRequest)+transitions*p.microUsdPerTransition;
 if(!Number.isSafeInteger(reservedMicroUsd)||reservedMicroUsd+p.otherServicesMicroUsd>1000000)throw Error('launch cost exceeds dev cap');
 const canonical=JSON.stringify(p);return {calls,transitions,reservedMicroUsd,canonical,digest:contentHash(Buffer.from(canonical))};
}
const key=(id:string)=>({pk:`SCIENTIFIC_LAUNCH_GRANT#${id}`,sk:'LAUNCH_GRANT'});
type Store=Pick<ScientificCampaignStoreV2,'inspect'|'inspectWorkflow'>;
async function ready(ddb:DynamoDBDocumentClient,signal:AbortSignal){signal.throwIfAborted();if(await ddb.config.region()!=='us-east-1'||await ddb.config.maxAttempts()!==1)throw Error('invalid launch admission SDK');}
/** Explicit funding command, never called by the runtime host. Allocates INSIDE
 * existing observer remaining-services reserve; no extra debit, refill or overwrite. */
export async function fundLaunchAdmissionV2(ddb:DynamoDBDocumentClient,store:Store,plan:LaunchAdmissionV2,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 await ready(ddb,signal);const p=structuredClone(plan),a=priceLaunchAdmissionV2(p),snap=await store.inspect(p.campaignId);
 if(snap.state.cancelled||snap.state.attempts.length||snap.registration.configurationHash!==p.configurationHash||snap.state.deadline!==p.deadline||clock()>=p.deadline)throw Error('launch funding requires fresh active campaign');
 const observer=(await ddb.send(new GetCommand({TableName:table,Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${p.campaignId}`,sk:'OBSERVER_GRANT'},ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!observer||observer.funded!==true||observer.cancelled!==false||observer.deadline!==p.deadline||observer.configuration_hash!==p.configurationHash
  ||!Number.isSafeInteger(observer.remaining_services_micro_usd)||a.reservedMicroUsd+p.otherServicesMicroUsd>observer.remaining_services_micro_usd)throw Error('launch does not fit funded remaining-services reserve');
 if(!p.observerPlan||p.observerPlan.functionArn?.split(':')[4]!==p.controllerArn.split(':')[4])throw Error('foreign launch funding parent');
 const parent=await loadObserverGrantV2(ddb,store,{campaignId:p.campaignId,configurationHash:p.configurationHash,plan:p.observerPlan,availableMicroUsd:observer.available_micro_usd},signal,clock);
 await ddb.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_CAMPAIGN#${p.campaignId}`,sk:'STATE'},ConditionExpression:'revision = :r AND digest = :d',ExpressionAttributeValues:{':r':snap.revision,':d':snap.digest}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${p.campaignId}`,sk:'OBSERVER_GRANT'},ConditionExpression:'plan_hash = :h AND remaining_services_micro_usd = :n AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':observer.plan_hash,':n':observer.remaining_services_micro_usd,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_VALIDATOR_GRANT#${p.campaignId}`,sk:'VALIDATOR_GRANT'},ConditionExpression:'grant_hash = :h AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':parent.validatorGrantHash,':yes':true,':no':false}}},
  {Put:{TableName:table,Item:{...key(p.campaignId),version:'14B.launch-grant.1',canonical:a.canonical,digest:a.digest,reserved_micro_usd:a.reservedMicroUsd,observer_hash:observer.plan_hash,funded:true,cancelled:false},ConditionExpression:'attribute_not_exists(pk)'}}
 ]}),{abortSignal:signal});return a;
}
export async function readLaunchAdmissionV2(ddb:DynamoDBDocumentClient,store:Store,plan:LaunchAdmissionV2,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 await ready(ddb,signal);const p=structuredClone(plan),a=priceLaunchAdmissionV2(p),snap=await store.inspect(p.campaignId);
 const now=clock();if(!Number.isSafeInteger(now)||now<0||snap.state.cancelled||now>=p.deadline||snap.state.deadline!==p.deadline||snap.registration.configurationHash!==p.configurationHash)throw Error('inactive launch campaign');
 const row=(await ddb.send(new GetCommand({TableName:table,Key:key(p.campaignId),ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!row||row.version!=='14B.launch-grant.1'||row.funded!==true||row.cancelled!==false||row.canonical!==a.canonical||row.digest!==a.digest||row.reserved_micro_usd!==a.reservedMicroUsd)throw Error('launch grant absent/corrupt');
 const observer=(await ddb.send(new GetCommand({TableName:table,Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${p.campaignId}`,sk:'OBSERVER_GRANT'},ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!observer||observer.funded!==true||observer.cancelled!==false||observer.plan_hash!==row.observer_hash||observer.configuration_hash!==p.configurationHash||observer.deadline!==p.deadline
  ||!Number.isSafeInteger(observer.remaining_services_micro_usd)||a.reservedMicroUsd+p.otherServicesMicroUsd>observer.remaining_services_micro_usd)throw Error('launch funding parent changed');
 if(!p.observerPlan||p.observerPlan.functionArn?.split(':')[4]!==p.controllerArn.split(':')[4])throw Error('foreign launch funding parent');
 const parent=await loadObserverGrantV2(ddb,store,{campaignId:p.campaignId,configurationHash:p.configurationHash,plan:p.observerPlan,availableMicroUsd:observer.available_micro_usd},signal,clock);
 if(parent.allocation.planHash!==row.observer_hash)throw Error('launch funding parent changed');
 return {allocation:a,snapshot:snap,observerHash:row.observer_hash,validatorHash:parent.validatorGrantHash};
}
/** Separate immutable start slot prevents replay across dispatcher invocations. */
export async function startScientificLaunchV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient},store:Store,request:ObserverRequestV2,plan:LaunchAdmissionV2,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const r=structuredClone(request),p=structuredClone(plan),timing=await readObserverTimingV2(clients.ddb,store,r.body,r.stage,r.executionArn,signal,clock);
 if(timing.campaignId!==p.campaignId||timing.configurationHash!==p.configurationHash||timing.parentDeadline!==r.parentDeadline||timing.campaignDeadline!==r.campaignDeadline||clock()-timing.enteredAt>30)throw Error('launch stage timing mismatch');
 const grant=await readLaunchAdmissionV2(clients.ddb,store,p,signal,clock);
 if(await clients.sfn.config.maxAttempts()!==1||await clients.sfn.config.region()!=='us-east-1')throw Error('invalid launch workflow SDK');
 const name='launch-'+contentHash(Buffer.from(JSON.stringify([p.campaignId,r.stage]))).slice(7),input=JSON.stringify(r),digest=contentHash(Buffer.from(input));
 if(Buffer.byteLength(input)>200000)throw Error('launch input oversized');
 await clients.ddb.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:table,Key:key(p.campaignId),ConditionExpression:'digest = :d AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':d':grant.allocation.digest,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${p.campaignId}`,sk:'OBSERVER_GRANT'},ConditionExpression:'plan_hash = :h AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':grant.observerHash,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_VALIDATOR_GRANT#${p.campaignId}`,sk:'VALIDATOR_GRANT'},ConditionExpression:'grant_hash = :h AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':grant.validatorHash,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_CAMPAIGN#${p.campaignId}`,sk:'STATE'},ConditionExpression:'revision = :r AND digest = :d',ExpressionAttributeValues:{':r':grant.snapshot.revision,':d':grant.snapshot.digest}}},
  {Put:{TableName:table,Item:{pk:`SCIENTIFIC_CAMPAIGN#${p.campaignId}`,sk:`LAUNCH_WORKFLOW#${r.stage}`,name,input_hash:digest,grant_hash:grant.allocation.digest,outcome:'UNKNOWN'},ConditionExpression:'attribute_not_exists(pk)'}}
 ]}),{abortSignal:signal});signal.throwIfAborted();
 if(clock()-timing.enteredAt>30)throw Error('launch admission expired after claim');
 const result=await clients.sfn.send(new StartExecutionCommand({stateMachineArn:p.workflowArn,name,input}),{abortSignal:signal});
 const expected=`arn:aws:states:us-east-1:${p.controllerArn.split(':')[4]}:execution:adaptive-rho-dev-scientific-launch:${name}`;
 if(result.executionArn!==expected)throw Error('launch workflow unconfirmed; reconcile');return {executionArn:expected};
}
