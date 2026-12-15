import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import {monthlyExecutionCap,reserveMonthly} from './execution-envelope.js';
import {prepareAdaptiveScientificCampaign,type AdaptiveScientificPreparation} from './adaptive-scientific-preparation.js';
import {allocateAdaptiveAdmissionBudget,type AdaptiveAdmissionBudget} from './adaptive-admission-budget.js';
import {parseAdaptiveCompletionBinding,adaptiveScientificInputDigest} from './adaptive-scientific-completion.js';
import {parseAdaptiveControllerScope} from './adaptive-controller-scope.js';
import type {AdaptiveProcessor} from './adaptive-controller-process.js';
import type {AdaptiveScientificSourceOptions} from './adaptive-scientific-lineage.js';
import type {ScientificInputPortsV2} from './scientific-stage-inputs-v2.js';
import {adaptiveInlineRuntimeRegistryRow,tokenFreeAdaptiveWork} from './adaptive-runtime-registry.js';

type Writes=NonNullable<TransactWriteCommandInput['TransactItems']>;
type Prepared=Awaited<ReturnType<typeof prepareAdaptiveScientificCampaign>>;
const encode=(v:unknown)=>JSON.stringify(v),hash=(s:string)=>contentHash(Buffer.from(s));
const isHash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
const integer=(n:unknown,lo:number,hi:number):n is number=>Number.isSafeInteger(n)&&(n as number)>=lo&&(n as number)<=hi;
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))throw Error('invalid adaptive admission fields');};
export interface AdaptiveAdmissionReview {
 schemaVersion:'14B.adaptive-admission-review.1';preparationHash:string;bindingHash:string;budgetPlanHash:string;financialEvidenceHash:string;
 month:string;observedAt:number;expiresAt:number;observedAccountCostMicroUsd:number;parentReservedMicroUsd:number;maximumAdditionalMicroUsd:number;
}
interface AdmissionInput {body:string;options:AdaptiveScientificSourceOptions;specification:AdaptiveScientificPreparation;prepared:Prepared;
 bindingRaw:string;budget:AdaptiveAdmissionBudget;inlineRegistryCompletionArn?:string}
/** INTERNAL, disarmed funding adapter; no Lambda handler, client factory, IAM,
 * launch activation or transport send. The trusted opt-in host must install a
 * reviewed immutable scope/pin, NOT accept this review from a worker payload.
 * Review hashes bind evidence; they do not establish user approval by themselves.
 * Only adaptive-launch-host composes this adapter; legacy deployed handlers do not. */
export class AdaptiveScientificAdmissionStore {
 private readonly input:AdmissionInput;private readonly review:AdaptiveAdmissionReview;private readonly reviewHash:string;
 constructor(private readonly client:DynamoDBDocumentClient,private readonly table:string,input:AdmissionInput,reviewRaw:string,reviewPin:string,
  private readonly parent:ScientificInputPortsV2,private readonly processor:AdaptiveProcessor,private readonly clock=()=>Math.floor(Date.now()/1000)){
  this.input=structuredClone(input);this.review=JSON.parse(reviewRaw);this.reviewHash=hash(reviewRaw);
  const r=this.review,b=parseAdaptiveCompletionBinding(this.input.bindingRaw);
  exact(r,['schemaVersion','preparationHash','bindingHash','budgetPlanHash','financialEvidenceHash','month','observedAt','expiresAt','observedAccountCostMicroUsd','parentReservedMicroUsd','maximumAdditionalMicroUsd']);
  if(!table||!isHash(reviewPin)||reviewPin!==this.reviewHash||reviewRaw!==encode(r)||r.schemaVersion!=='14B.adaptive-admission-review.1'||
   [r.preparationHash,r.bindingHash,r.budgetPlanHash,r.financialEvidenceHash].some(v=>!isHash(v))||
   r.preparationHash!==hash(input.prepared.manifest)||r.bindingHash!==hash(input.bindingRaw)||r.budgetPlanHash!==hash(encode(input.budget))||
   !integer(r.observedAt,0,Number.MAX_SAFE_INTEGER)||!integer(r.expiresAt,r.observedAt+1,r.observedAt+43200)||r.expiresAt<b.deadline||
   !integer(r.observedAccountCostMicroUsd,0,20000000)||!integer(r.parentReservedMicroUsd,1,1000000)||!integer(r.maximumAdditionalMicroUsd,1,1000000)||
   r.month!==new Date(r.observedAt*1000).toISOString().slice(0,7)||r.month!==new Date(b.deadline*1000).toISOString().slice(0,7))throw Error('unbound adaptive financial review');
 }
 private async get(key:{pk:string;sk:string},signal:AbortSignal){signal.throwIfAborted();return(await this.client.send(new GetCommand({TableName:this.table,Key:key,ConsistentRead:true}),{abortSignal:signal})).Item;}
 private check(key:{pk:string;sk:string},fields:Record<string,unknown>):Writes[number]{const entries=Object.entries(fields);return {ConditionCheck:{TableName:this.table,Key:key,
  ConditionExpression:entries.map((_,i)=>`#n${i} = :v${i}`).join(' AND '),ExpressionAttributeNames:Object.fromEntries(entries.map(([k],i)=>[`#n${i}`,k])),
  ExpressionAttributeValues:Object.fromEntries(entries.map(([,v],i)=>[`:v${i}`,v]))}};}
 private put(Item:Record<string,unknown>):Writes[number]{return{Put:{TableName:this.table,Item,ConditionExpression:'attribute_not_exists(pk)'}};}
 private absent(pk:string,sk:string):Writes[number]{return{ConditionCheck:{TableName:this.table,Key:{pk,sk},ConditionExpression:'attribute_not_exists(pk)'}};}
 private time(floor:number){const now=this.clock(),r=this.review,b=parseAdaptiveCompletionBinding(this.input.bindingRaw);
  if(!integer(now,Math.max(floor,r.observedAt,this.input.budget.windowStart),Math.min(r.expiresAt,b.deadline)-1)||now-r.observedAt>43200||
   new Date(now*1000).toISOString().slice(0,7)!==r.month)throw Error('adaptive financial review expired/clock regressed');return now;}
 private records(){const i=this.input,b=parseAdaptiveCompletionBinding(i.bindingRaw),r=this.review,m=JSON.parse(i.prepared.manifest),
  scope=parseAdaptiveControllerScope(Buffer.from(i.prepared.artifacts['controller-scope.json']),m.controllerHash),
  allocation=allocateAdaptiveAdmissionBudget(i.budget,scope,r.parentReservedMicroUsd,i.budget.windowStart),
  pk=`SCIENTIFIC_CAMPAIGN#${b.parentCampaign}`,ak=`ADAPTIVE_CAMPAIGN#${b.adaptiveCampaign}`;
  if(allocation.additionalReservedMicroUsd>r.maximumAdditionalMicroUsd)throw Error('adaptive funding exceeds review');
  const canonical=encode({schemaVersion:'14B.adaptive-funded-admission.1',reviewHash:this.reviewHash,preparationHash:r.preparationHash,bindingHash:r.bindingHash,
   grantHash:b.grantHash,initialSessionHash:b.initialSessionHash,parentCampaign:b.parentCampaign,adaptiveCampaign:b.adaptiveCampaign,month:r.month,allocation,
   funded:true,launchAuthorized:false}),receipt={pk:ak,sk:'ADMISSION',version:'14B.adaptive-funded-admission.1',canonical,digest:hash(canonical)};
  const items=[receipt,{pk,sk:'ADAPTIVE_BINDING',version:b.schemaVersion,canonical:i.bindingRaw,digest:hash(i.bindingRaw),enabled:true},
   {pk:ak,sk:'GRANT',grant_hash:b.grantHash,initial_session_hash:b.initialSessionHash,funded:true,cancelled:false,adaptive_launch_enabled:false,
    maximum_micro_usd:scope.cost.maximumMicroUsd,per_start_micro_usd:scope.cost.perStartMicroUsd,maximum_starts:scope.maximumStarts,maximum_workers:scope.maximumWorkers,
    deadline:b.deadline,runtime_hash:b.runtimeHash,maximum_task_seconds:scope.runtime.taskSeconds,parent_binding_hash:hash(i.bindingRaw),admission_hash:receipt.digest,
    controller_scope_hash:m.controllerHash,controller_execution_arn:scope.executionArn,gateway_scope_hash:m.gatewayHash,watchdog_scope_hash:m.watchdogHash,
    maximum_progress_samples:scope.maximumSamples,progress_interval_ms:scope.progressIntervalMilliseconds},
   {pk:ak,sk:'SESSION',version:'14B.adaptive-store.1',canonical:i.prepared.artifacts['initial-session.json'],digest:b.initialSessionHash,
    initial_digest:b.initialSessionHash,revision:0,grant_hash:b.grantHash},
   {pk:`ADMISSION#${b.adaptiveCampaign}`,sk:'STATE',kind:'ADAPTIVE_SCIENTIFIC_V1',admission_hash:receipt.digest}];
  if(i.inlineRegistryCompletionArn){
   const raw=encode({schemaVersion:'14B.adaptive-runtime-package.1',prepared:i.prepared,bindingRaw:i.bindingRaw,
    work:tokenFreeAdaptiveWork(i.body),options:i.options,completionFunctionArn:i.inlineRegistryCompletionArn});
   items.push(adaptiveInlineRuntimeRegistryRow(raw,receipt.digest));
  }
  return {b,r,pk,ak,allocation,receipt,items};
 }
 /** Read-only reconciliation; never authorizes activation or a refund. Rejects
  * partial state and changed grants rather than interpreting them as a retry. */
 async inspect(signal:AbortSignal){const e=this.records(),first=await this.get({pk:e.ak,sk:'ADMISSION'},signal);if(!first)return null;
  for(const expected of e.items){const actual=expected.sk==='ADMISSION'?first:await this.get({pk:expected.pk,sk:expected.sk},signal);
   if(!actual||Object.keys(actual).length!==Object.keys(expected).length||Object.entries(expected).some(([k,v])=>encode(actual[k])!==encode(v)))throw Error('adaptive admission partial/changed/conflicting');}
  return Object.freeze({admissionHash:e.receipt.digest,additionalReservedMicroUsd:e.allocation.additionalReservedMicroUsd,launchAuthorized:false as const});
 }
 async admit(signal:AbortSignal){signal.throwIfAborted();const started=this.time(0),i=this.input;
  // Re-derive ALL ten files from accepted versioned upstream data and actual C#
  // create+inspect, not just caller-provided inventory hashes.
  const verified=await prepareAdaptiveScientificCampaign(i.body,i.options,i.specification,this.parent,this.processor,signal,this.clock);
  if(verified.manifest!==i.prepared.manifest||Object.keys(verified.artifacts).length!==Object.keys(i.prepared.artifacts).length||
   Object.entries(verified.artifacts).some(([k,v])=>i.prepared.artifacts[k as keyof typeof i.prepared.artifacts]!==v))throw Error('adaptive preparation changed');
  const {b,r,pk,ak,allocation,receipt,items}=this.records(),m=JSON.parse(verified.manifest),lineage=JSON.parse(verified.artifacts['lineage.json']),spec=i.specification;
  if(b.parentCampaign!==m.parentCampaign||b.parentDigest!==m.parentDigest||b.configurationHash!==lineage.campaignConfigurationHash||b.parentRevision!==lineage.campaignRevision||
   b.adaptiveCampaign!==m.campaign||b.grantHash!==m.intentHash||b.initialSessionHash!==m.initialSessionHash||b.lineageHash!==hash(verified.artifacts['lineage.json'])||
   b.runtimeHash!==hash(encode(spec.runtime))||b.runtimeInventoryHash!==spec.runtimeInventoryHash||b.validatorSourceHash!==spec.validatorSourceHash||
   b.inputDigest!==adaptiveScientificInputDigest(i.body)||b.deadline!==spec.deadline||b.workflowExecutionArn.split(':')[4]!==spec.runtime.cluster.split(':')[4]||
   Buffer.byteLength(verified.artifacts['initial-session.json'])>262144)throw Error('adaptive parent/preparation binding differs');
  const parent=await this.parent.campaign.inspect(b.parentCampaign);
  if(parent.digest!==b.parentDigest||parent.revision!==b.parentRevision||hash(parent.canonical)!==parent.digest||parent.registration.month!==r.month||
   parent.registration.configurationHash!==b.configurationHash||parent.state.cancelled||parent.state.deadline<b.deadline||
   parent.state.reservedMicroUsd!==r.parentReservedMicroUsd||parent.state.attempts.some(a=>!a.stopped||['execution','reduction'].includes(a.stage)))
   throw Error('adaptive parent changed/active/legacy-owned');
  const prior=await this.inspect(signal);if(prior)return{...prior,replayed:true};
  const monthKey={pk:`MONTH#${r.month}`,sk:'EXECUTION_RESERVATIONS'},month=await this.get(monthKey,signal),amount=month?.reserved_micro_usd,
   hasCap=!!month&&Object.hasOwn(month,'cap_micro_usd'),cap=monthlyExecutionCap(month?.cap_micro_usd);
  if(!integer(amount,r.parentReservedMicroUsd,cap))throw Error('adaptive monthly reservation corrupt');
  const after=reserveMonthly(amount,allocation.additionalReservedMicroUsd,cap);
  // The monthly ledger remains cumulative and non-refundable. Do not add those
  // historical reservations to actual AWS spend a second time: the independent
  // account evidence gate binds actual spend plus this campaign's parent and
  // adaptive-child reservations, while reserveMonthly bounds the cumulative row.
  if(r.observedAccountCostMicroUsd+r.parentReservedMicroUsd+allocation.additionalReservedMicroUsd>20000000)
   throw Error('adaptive account budget guard exceeded');
  const wf=encode({campaignId:b.parentCampaign,configurationHash:b.configurationHash,executionArn:b.workflowExecutionArn});
  const writes:Writes=[this.check({pk,sk:'STATE'},{version:'14B.campaign-store.2',revision:parent.revision,digest:parent.digest,canonical:parent.canonical}),
   this.check({pk,sk:'WORKFLOW'},{version:'14B.scientific-workflow.2',canonical:wf,digest:hash(wf)}),
   this.check({pk:`ADMISSION#${b.parentCampaign}`,sk:'STATE'},{kind:'SCIENTIFIC_CAMPAIGN_V2',registration_hash:hash(encode(parent.registration))}),
   ...['ADAPTIVE_COMPLETION','STAGE_RESULT#execution','STAGE_RESULT#reduction','CALLBACK_INTENT#execution','CALLBACK_INTENT#reduction'].map(sk=>this.absent(pk,sk))];
  for(const ref of lineage.dependencies){const key={pk,sk:`STAGE_RESULT#${ref.stage}`},row=await this.get(key,signal);
   if(!row||row.version!=='14B.stage-result.2'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>16384||hash(row.canonical)!==row.digest||
    row.artifact_canonical!==encode(ref))throw Error('adaptive accepted ancestor changed');
   const value=JSON.parse(row.canonical);if(encode(value.artifact)!==encode(ref)||!isHash(value.inputDigest)||!isHash(value.validatorHash))throw Error('adaptive ancestor receipt corrupt');
   writes.push(this.check(key,{version:row.version,canonical:row.canonical,digest:row.digest,artifact_canonical:row.artifact_canonical}));}
  writes.push({Update:{TableName:this.table,Key:monthKey,UpdateExpression:'ADD reserved_micro_usd :delta',
   ConditionExpression:`reserved_micro_usd = :prior AND ${hasCap?'cap_micro_usd = :cap':'attribute_not_exists(cap_micro_usd)'}`,
   ExpressionAttributeValues:{':delta':allocation.additionalReservedMicroUsd,':prior':amount,...(hasCap?{':cap':cap}:{})}}},...items.map(row=>this.put(row)));
  const fresh=this.time(started);if(fresh-started>30)throw Error('adaptive admission reads exceeded freshness bound');
  allocateAdaptiveAdmissionBudget(i.budget,JSON.parse(verified.artifacts['controller-scope.json']),r.parentReservedMicroUsd,fresh);
  if(await this.client.config.maxAttempts()!==1)throw Error('adaptive admission write retries must be disabled');
  if(this.time(fresh)-started>30)throw Error('adaptive admission final snapshot expired');signal.throwIfAborted();
  try{await this.client.send(new TransactWriteCommand({TransactItems:writes}),{abortSignal:signal});}catch(error){
   if(String((error as Error).name).includes('AccessDenied'))throw error;
   // Unknown ACK: only exact read reconciliation of all written rows.
   let recovered;try{recovered=await this.inspect(signal);}catch(readError){if(String((readError as Error).name).includes('AccessDenied'))throw readError;throw error;}
   if(!recovered)throw error;return{...recovered,replayed:true};
  }
  const confirmed=await this.inspect(signal);if(!confirmed||confirmed.admissionHash!==receipt.digest)throw Error('adaptive admission unconfirmed');
  return{...confirmed,replayed:false};
 }
}
