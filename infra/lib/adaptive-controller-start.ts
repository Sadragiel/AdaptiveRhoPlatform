import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import {isDeepStrictEqual} from 'node:util';
import {contentHash} from './cloud-worker-contract.js';
import {AdaptiveRuntimeRegistry,tokenFreeAdaptiveWork} from './adaptive-runtime-registry.js';
import {adaptiveControllerCompletionWorkflow} from './adaptive-controller-completion-workflow.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';

const encode=(v:unknown)=>JSON.stringify(v),hash=(raw:string)=>contentHash(Buffer.from(raw)),isHash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid controller start fields');};
type Loaded=Awaited<ReturnType<AdaptiveRuntimeRegistry['load']>>;
type Writes=NonNullable<TransactWriteCommandInput['TransactItems']>;
export interface AdaptiveStartReview {
 schemaVersion:'14B.adaptive-start-review.1';registryHash:string;workflowArn:string;workflowDefinitionHash:string;invokerArn:string;
 completionTimeoutSeconds:number;financialEvidenceHash:string;serviceBoundsHash:string;observedAt:number;expiresAt:number;
}
type StartClaim=Readonly<{canonical:string;digest:string;input:string;name:string;executionArn:string;workflowArn:string;owner:string}>;
const claims=new WeakSet<object>();
/** INTERNAL activation transaction, NOT a public handler or approval generator.
 * Trusted installed host must verify/install a user-approved deployment/financial
 * envelope and actual service-volume proof. Hashes alone establish no authority.
 * No funding, budget debit/refund or task mutation occurs in this adapter. */
export class AdaptiveControllerStartStore {
 private readonly review:AdaptiveStartReview;private readonly reviewHash:string;
 constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string,private readonly parentId:string,
  reviewRaw:string,reviewPin:string,private readonly registry:Pick<AdaptiveRuntimeRegistry,'load'>,
  private readonly ports:{parent:Pick<ScientificCampaignStoreV2,'inspect'>;sessions:Pick<AdaptiveSessionStore,'inspect'>},private readonly clock=()=>Math.floor(Date.now()/1000)){
  const r=this.review=JSON.parse(reviewRaw);this.reviewHash=hash(reviewRaw);
  exact(r,['schemaVersion','registryHash','workflowArn','workflowDefinitionHash','invokerArn','completionTimeoutSeconds','financialEvidenceHash','serviceBoundsHash','observedAt','expiresAt']);
  if(!table||typeof parentId!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(parentId)||/[\r\n]/.test(parentId)||encode(r)!==reviewRaw||reviewRaw.length>4096||this.reviewHash!==reviewPin||
   r.schemaVersion!=='14B.adaptive-start-review.1'||[r.registryHash,r.workflowDefinitionHash,r.financialEvidenceHash,r.serviceBoundsHash,reviewPin].some(s=>!isHash(s))||
   !Number.isSafeInteger(r.observedAt)||r.observedAt<0||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=r.observedAt||r.expiresAt>r.observedAt+43200)
   throw Error('unbound controller start review');
 }
 private key(pk:string,sk:string){return{pk,sk};}
 private async get(pk:string,sk:string,signal:AbortSignal){signal.throwIfAborted();return(await this.db.send(new GetCommand({TableName:this.table,Key:this.key(pk,sk),ConsistentRead:true}),{abortSignal:signal})).Item;}
 private check(pk:string,sk:string,fields:Record<string,unknown>):Writes[number]{const entries=Object.entries(fields);return {ConditionCheck:{TableName:this.table,Key:this.key(pk,sk),
  ConditionExpression:entries.map((_,i)=>`#n${i} = :v${i}`).join(' AND '),ExpressionAttributeNames:Object.fromEntries(entries.map(([k],i)=>[`#n${i}`,k])),ExpressionAttributeValues:Object.fromEntries(entries.map(([,v],i)=>[`:v${i}`,v]))}};}
 private absent(pk:string,sk:string):Writes[number]{return{ConditionCheck:{TableName:this.table,Key:this.key(pk,sk),ConditionExpression:'attribute_not_exists(pk)'}};}
 private time(loaded:Loaded,floor=0){const now=this.clock(),r=this.review,b=loaded.binding;
  if(!Number.isSafeInteger(now)||now<Math.max(floor,r.observedAt)||now>=Math.min(r.expiresAt,b.deadline)||r.expiresAt<b.deadline||now-r.observedAt>43200||
   new Date(now*1000).toISOString().slice(0,7)!==new Date(r.observedAt*1000).toISOString().slice(0,7))throw Error('controller start review expired');return now;}
 async inspectDefinition(signal:AbortSignal){
  const loaded=await this.registry.load(this.parentId,signal),r=this.review,b=loaded.binding,account=b.workflowExecutionArn.split(':')[4],
   intent=JSON.parse(loaded.package.prepared.artifacts['admission-intent.json']),schedule=intent.specification.scheduler;
  if(loaded.registryHash!==r.registryHash||b.parentCampaign!==this.parentId||typeof r.workflowArn!=='string'||
   !new RegExp(`^arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-adaptive-controller:[1-9][0-9]{0,8}$`).test(r.workflowArn)||/[\r\n]/.test(r.workflowArn)||
   typeof r.invokerArn!=='string'||!new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]{0,8}$`).test(r.invokerArn)||/[\r\n]/.test(r.invokerArn))throw Error('controller workflow outside review');
  const composed=adaptiveControllerCompletionWorkflow(loaded.controller,loaded.manifest.controllerHash,schedule,
   {functionArn:loaded.package.completionFunctionArn,parentCampaign:b.parentCampaign,timeoutSeconds:r.completionTimeoutSeconds}),definition=encode(composed.definition);
  if(hash(definition)!==r.workflowDefinitionHash)throw Error('controller definition differs from review');
  const now=this.time(loaded);if(now+schedule.workflowTimeoutSeconds>b.deadline)throw Error('insufficient controller lifetime');
  return {loaded,definition,workflowArn:r.workflowArn};
 }
 private async guards(loaded:Loaded,body:string,signal:AbortSignal,armed:boolean){
  const b=loaded.binding,c=loaded.controller,m=loaded.manifest,pk=`SCIENTIFIC_CAMPAIGN#${b.parentCampaign}`,ak=`ADAPTIVE_CAMPAIGN#${b.adaptiveCampaign}`;
  parseScientificWorkV2(body,'execution');if(tokenFreeAdaptiveWork(body)!==loaded.package.work)throw Error('controller callback differs from frozen input');
  const now=this.time(loaded),parent=await this.ports.parent.inspect(b.parentCampaign),session=await this.ports.sessions.inspect(b.adaptiveCampaign,signal),state=JSON.parse(session.canonical);
  if(parent.digest!==b.parentDigest||parent.revision!==b.parentRevision||parent.state.cancelled||parent.state.attempts.some(a=>!a.stopped||['execution','reduction'].includes(a.stage))||
   parent.registration.configurationHash!==b.configurationHash||session.digest!==b.initialSessionHash||session.initialDigest!==b.initialSessionHash||session.summary.revision!==0||
   session.summary.active!==0||session.summary.starts!==0||state.Cancelled)throw Error('controller start parent/session changed');
  const grant=await this.get(ak,'GRANT',signal),admission=await this.get(ak,'ADMISSION',signal),registry=await this.get(pk,'RUNTIME_BINDING',signal);
  if(!grant||!admission||typeof admission.canonical!=='string'||hash(admission.canonical)!==admission.digest||grant.admission_hash!==admission.digest||registry?.digest!==this.review.registryHash)
   throw Error('controller start admission absent/corrupt');
  const fields={grant_hash:b.grantHash,initial_session_hash:b.initialSessionHash,funded:true,cancelled:false,adaptive_launch_enabled:armed,
   maximum_micro_usd:c.cost.maximumMicroUsd,per_start_micro_usd:c.cost.perStartMicroUsd,maximum_starts:c.maximumStarts,maximum_workers:c.maximumWorkers,
   deadline:b.deadline,runtime_hash:b.runtimeHash,maximum_task_seconds:c.runtime.taskSeconds,parent_binding_hash:hash(loaded.package.bindingRaw),admission_hash:admission.digest,
   controller_scope_hash:m.controllerHash,controller_execution_arn:c.executionArn,gateway_scope_hash:m.gatewayHash,watchdog_scope_hash:m.watchdogHash,
   maximum_progress_samples:c.maximumSamples,progress_interval_ms:c.progressIntervalMilliseconds};
  if(Object.entries(fields).some(([k,v])=>grant[k]!==v))throw Error('controller grant is not in reviewed state');
  const bound=await this.get(pk,'ADAPTIVE_BINDING',signal),workflow=await this.get(pk,'WORKFLOW',signal),capacity=await this.get('EXECUTION_GLOBAL','CAPACITY',signal),
   workflowCanonical=encode({campaignId:b.parentCampaign,configurationHash:b.configurationHash,executionArn:b.workflowExecutionArn});
  if(bound?.enabled!==true||bound?.canonical!==loaded.package.bindingRaw||bound?.digest!==hash(loaded.package.bindingRaw)||
   workflow?.canonical!==workflowCanonical||workflow?.digest!==hash(workflowCanonical)||capacity?.active!==0)throw Error('controller parent binding/workflow/capacity changed');
  const checks:Writes=[this.check(pk,'STATE',{digest:b.parentDigest,revision:b.parentRevision}),
   this.check(pk,'ADAPTIVE_BINDING',{canonical:loaded.package.bindingRaw,digest:hash(loaded.package.bindingRaw),enabled:true}),
   this.check(pk,'RUNTIME_BINDING',{digest:this.review.registryHash,canonical:registry.canonical}),
   this.check(ak,'ADMISSION',{digest:admission.digest,canonical:admission.canonical}),
   this.check(ak,'SESSION',{digest:b.initialSessionHash,initial_digest:b.initialSessionHash,revision:0,grant_hash:b.grantHash}),
   this.check(pk,'WORKFLOW',{canonical:encode({campaignId:b.parentCampaign,configurationHash:b.configurationHash,executionArn:b.workflowExecutionArn})}),
   this.check('EXECUTION_GLOBAL','CAPACITY',{active:0}),this.absent(pk,'ADAPTIVE_COMPLETION_HOST'),this.absent(pk,'ADAPTIVE_COMPLETION'),this.absent(pk,'CALLBACK_INTENT#execution'),this.absent(ak,'TICK_CURSOR')];
  for(const ref of loaded.lineage.dependencies){const row=await this.get(pk,'STAGE_RESULT#'+ref.stage,signal);
   if(!row||row.artifact_canonical!==encode(ref)||typeof row.canonical!=='string'||hash(row.canonical)!==row.digest)throw Error('controller ancestor changed');
   checks.push(this.check(pk,'STAGE_RESULT#'+ref.stage,{digest:row.digest,artifact_canonical:encode(ref)}));}
  const fresh=this.time(loaded,now);if(fresh-now>20)throw Error('controller start guards stale');
  checks.push({ConditionCheck:{TableName:this.table,Key:this.key('WATCHDOG','HEALTH'),
   ConditionExpression:'last_success >= :fresh AND last_success <= :now AND adaptive_last_success >= :fresh AND adaptive_last_success <= :now AND adaptive_version = :version AND adaptive_scope_hash = :scope',
   ExpressionAttributeValues:{':fresh':fresh-90,':now':fresh,':version':'14B.adaptive-watchdog.1',':scope':m.watchdogHash}}});
  return{checks,fields,pk,ak};
 }
 async claim(body:string,context:{invokedFunctionArn:string;awsRequestId:string},signal:AbortSignal):Promise<StartClaim>{
  exact(context,['invokedFunctionArn','awsRequestId']);if(context.invokedFunctionArn!==this.review.invokerArn||typeof context.awsRequestId!=='string'||context.awsRequestId.length!==36||
   !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(context.awsRequestId))throw Error('unbound start owner');
  const {loaded}=await this.inspectDefinition(signal),{checks,fields,pk,ak}=await this.guards(loaded,body,signal,false),r=this.review,
   input=encode({schemaVersion:'14B.adaptive-controller-input.1',work:JSON.parse(body)}),name=loaded.controller.executionArn.split(':').at(-1)!,
   canonical=encode({schemaVersion:'14B.adaptive-controller-start.1',owner:context.awsRequestId,reviewHash:this.reviewHash,registryHash:r.registryHash,
    workflowArn:r.workflowArn,definitionHash:r.workflowDefinitionHash,executionArn:loaded.controller.executionArn,inputHash:hash(input),parentInputDigest:loaded.binding.inputDigest});
  const grantCheck=this.check(ak,'GRANT',fields).ConditionCheck!;
  if(await this.db.config.region()!=='us-east-1'||await this.db.config.maxAttempts()!==1)throw Error('controller start retries forbidden');
  await this.db.send(new TransactWriteCommand({TransactItems:[...checks,
   {Update:{...grantCheck,UpdateExpression:'SET adaptive_launch_enabled = :enabled, controller_start_hash = :start',
    ExpressionAttributeValues:{...grantCheck.ExpressionAttributeValues,':enabled':true,':start':hash(canonical)}}},
   {Put:{TableName:this.table,Item:{...this.key(pk,'ADAPTIVE_CONTROLLER_START'),version:'14B.adaptive-controller-start.1',canonical,digest:hash(canonical)},ConditionExpression:'attribute_not_exists(pk)'}}]}),{abortSignal:signal});
  // Never reconcile a lost claim ACK into permission to send.
  const claim=Object.freeze({canonical,digest:hash(canonical),input,name,executionArn:loaded.controller.executionArn,workflowArn:r.workflowArn,owner:context.awsRequestId});claims.add(claim);return claim;
 }
 async beforeSend(claim:StartClaim,body:string,signal:AbortSignal){
  if(!claims.has(claim))throw Error('unacknowledged controller start intent');
  const {loaded}=await this.inspectDefinition(signal),{pk,ak}=await this.guards(loaded,body,signal,true),
   row=await this.get(pk,'ADAPTIVE_CONTROLLER_START',signal),grant=await this.get(ak,'GRANT',signal),health=await this.get('WATCHDOG','HEALTH',signal),now=this.time(loaded);
  if(row?.canonical!==claim.canonical||row?.digest!==claim.digest||grant?.controller_start_hash!==claim.digest||
   health?.adaptive_scope_hash!==loaded.manifest.watchdogHash||health?.adaptive_version!=='14B.adaptive-watchdog.1'||
   !Number.isSafeInteger(health.last_success)||!Number.isSafeInteger(health.adaptive_last_success)||health.last_success<now-90||health.last_success>now||health.adaptive_last_success<now-90||health.adaptive_last_success>now)
   throw Error('controller send guard changed');
 }
 async acknowledge(claim:StartClaim,executionArn:string,signal:AbortSignal){
  if(!claims.has(claim)||executionArn!==claim.executionArn)throw Error('controller start response differs');claims.delete(claim);
  const pk=`SCIENTIFIC_CAMPAIGN#${this.parentId}`,canonical=encode({schemaVersion:'14B.adaptive-controller-start-ack.1',startHash:claim.digest,executionArn});
  await this.db.send(new TransactWriteCommand({TransactItems:[this.check(pk,'ADAPTIVE_CONTROLLER_START',{digest:claim.digest,canonical:claim.canonical}),
   {Put:{TableName:this.table,Item:{...this.key(pk,'ADAPTIVE_CONTROLLER_START_ACK'),version:'14B.adaptive-controller-start-ack.1',canonical,digest:hash(canonical)},ConditionExpression:'attribute_not_exists(pk)'}}]}),{abortSignal:signal});
 }
}
export interface AdaptiveControllerStartTransport {
 /** Must describe the exact qualified STANDARD version; no mutable alias. */
 describe(arn:string,signal:AbortSignal):Promise<{arn:string;definition:string;type:string;status:string}>;
 start(request:{stateMachineArn:string;name:string;input:string},signal:AbortSignal):Promise<{executionArn:string}>;
}
export async function startAdaptiveControllerOnce(store:AdaptiveControllerStartStore,body:string,context:{invokedFunctionArn:string;awsRequestId:string},
 transport:AdaptiveControllerStartTransport,signal:AbortSignal){
 const expected=await store.inspectDefinition(signal),observed=await transport.describe(expected.workflowArn,signal);
 if(observed.arn!==expected.workflowArn||observed.type!=='STANDARD'||observed.status!=='ACTIVE'||
  !isDeepStrictEqual(JSON.parse(observed.definition),JSON.parse(expected.definition)))throw Error('deployed controller workflow differs');
 const claim=await store.claim(body,context,signal);await store.beforeSend(claim,body,signal);signal.throwIfAborted();
 let result;try{result=await transport.start({stateMachineArn:claim.workflowArn,name:claim.name,input:claim.input},signal);}
 catch(e){if(/AccessDenied|Unauthorized/.test((e as Error).name))throw e;throw Error('controller start unconfirmed; reconcile without resubmission');}
 await store.acknowledge(claim,result.executionArn,signal);
 return {schemaVersion:'14B.adaptive-controller-started.1',executionArn:result.executionArn,startHash:claim.digest};
}
