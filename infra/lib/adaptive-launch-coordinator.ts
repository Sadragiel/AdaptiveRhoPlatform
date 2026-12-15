import {GetCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {isDeepStrictEqual} from 'node:util';
import {contentHash} from './cloud-worker-contract.js';
import {prepareAdaptiveScientificCampaign,type AdaptiveScientificPreparation} from './adaptive-scientific-preparation.js';
import {AdaptiveScientificAdmissionStore,type AdaptiveAdmissionReview} from './adaptive-scientific-admission.js';
import {AdaptiveRuntimeRegistry} from './adaptive-runtime-registry.js';
import {AdaptiveControllerStartStore,startAdaptiveControllerOnce,type AdaptiveControllerStartTransport,type AdaptiveStartReview} from './adaptive-controller-start.js';
import {adaptiveControllerCompletionWorkflow} from './adaptive-controller-completion-workflow.js';
import {adaptiveScientificInputDigest,type AdaptiveCompletionBinding} from './adaptive-scientific-completion.js';
import {parseAdaptiveRegistryProfile,validateRegisteredAdaptiveBinding,type AdaptiveRegistryProfile} from './adaptive-registered-hosts.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
import {cacheAdaptiveUpstreamVersions,type AdaptiveScientificSourceOptions} from './adaptive-scientific-lineage.js';
import type {AdaptiveAdmissionBudget} from './adaptive-admission-budget.js';
import type {AdaptiveProcessor} from './adaptive-controller-process.js';
import type {ScientificInputPortsV2} from './scientific-stage-inputs-v2.js';

const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v))),digest=(s:string)=>contentHash(Buffer.from(s));
const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid adaptive launch fields');};
const isHash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
/** Installed operator-approved configuration, NOT a field accepted from an event.
 * Dynamic ancestors/token hashes are derived only after the four accepted stages.
 * The immutable scientific policy and static cost/runtime caps are fixed before them. */
export interface AdaptiveLaunchEnvelope {
 schemaVersion:'14B.adaptive-launch-envelope.1';profile:AdaptiveRegistryProfile;configurationHash:string;parentRegistrationIdentityHash:string;producerImageDigest:string;
 parentWorkflowExecutionArn:string;invokerArn:string;controllerWorkflowArn:string;controllerWorkflowHash:string;completionFunctionArn:string;
 completionTimeoutSeconds:number;specification:AdaptiveScientificPreparation;options:AdaptiveScientificSourceOptions;budget:AdaptiveAdmissionBudget;
 financial:{evidenceHash:string;serviceBoundsHash:string;observedAt:number;expiresAt:number;observedAccountCostMicroUsd:number;parentReservedMicroUsd:number;maximumAdditionalMicroUsd:number};
}
/** Stable parent identity that can be reviewed before the paid registration
 * write. `registeredAt` and `month` are deliberately excluded: the campaign
 * store creates and validates those values at registration time, so including
 * them would make an inert deployment depend on a future timestamp. */
export function adaptiveParentRegistrationIdentityHash(registration:{campaignId:string;configurationHash:string;envelope:unknown;rates:unknown;deadline:number}){
 return hash({campaignId:registration.campaignId,configurationHash:registration.configurationHash,envelope:registration.envelope,rates:registration.rates,deadline:registration.deadline});
}
export interface AdaptiveLaunchPorts {
 db:DynamoDBDocumentClient;table:string;parent:ScientificInputPortsV2;processor:AdaptiveProcessor;registry:AdaptiveRuntimeRegistry;
 transport:AdaptiveControllerStartTransport;
 /** Trusted capability, not user JSON. Must re-read pinned financial evidence and
  * prove invocation/byte/request caps against the deployed runtime before writes.
  * The opt-in installed host reads the pinned immutable evidence capsule; a new
  * paid-run approval and reviewed IaC are still required before cloud use. */
 verifyEvidence(envelope:Readonly<AdaptiveLaunchEnvelope>,signal:AbortSignal):Promise<void>;
 sleep(milliseconds:number,signal:AbortSignal):Promise<void>;
 /** Trusted host-only diagnostic hook. It receives a closed, non-secret phase
  * code and never an exception, payload, resource identifier or credential. */
 diagnosticPhase?(phase:AdaptiveLaunchPhase):void;
}
export type AdaptiveLaunchPhase='LAUNCH_IDENTITY'|'LAUNCH_EVIDENCE'|'LAUNCH_SERVICE_EVIDENCE'|'LAUNCH_PARENT'|'LAUNCH_PREPARATION'|
 'LAUNCH_CONTROLLER_DEFINITION'|'LAUNCH_ADMISSION'|'LAUNCH_REGISTRY'|'LAUNCH_WATCHDOG'|'LAUNCH_CONTROLLER_START';
export function parseAdaptiveLaunchEnvelope(raw:string,pin:string):AdaptiveLaunchEnvelope{
 if(typeof raw!=='string'||Buffer.byteLength(raw)>65536||digest(raw)!==pin)throw Error('adaptive launch deployment pin mismatch');
 const e=JSON.parse(raw) as AdaptiveLaunchEnvelope;
 exact(e,['schemaVersion','profile','configurationHash','parentRegistrationIdentityHash','producerImageDigest','parentWorkflowExecutionArn','invokerArn','controllerWorkflowArn','controllerWorkflowHash','completionFunctionArn',
  'completionTimeoutSeconds','specification','options','budget','financial']);
 exact(e.financial,['evidenceHash','serviceBoundsHash','observedAt','expiresAt','observedAccountCostMicroUsd','parentReservedMicroUsd','maximumAdditionalMicroUsd']);
 const p=parseAdaptiveRegistryProfile(encode(e.profile),hash(e.profile)),s=e.specification,f=e.financial,a=p.runtime.cluster.split(':')[4];
 const arn=(v:unknown,pattern:string)=>typeof v==='string'&&new RegExp(`^arn:aws:${pattern}$`).test(v)&&!/[\r\n]/.test(v);
 const n=(v:unknown,lo:number,hi:number)=>Number.isSafeInteger(v)&&(v as number)>=lo&&(v as number)<=hi;
 if(encode(e)!==raw||e.schemaVersion!=='14B.adaptive-launch-envelope.1'||[e.configurationHash,e.parentRegistrationIdentityHash,e.producerImageDigest,e.controllerWorkflowHash,f.evidenceHash,f.serviceBoundsHash].some(s=>!isHash(s))||
  !arn(e.parentWorkflowExecutionArn,`states:us-east-1:${a}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}`)||
  !arn(e.invokerArn,`lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]{0,8}`)||
  !arn(e.controllerWorkflowArn,`states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:[1-9][0-9]{0,8}`)||
  !arn(e.completionFunctionArn,`lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-completion:[1-9][0-9]{0,8}`)||
  !n(e.completionTimeoutSeconds,2,125)||!n(f.observedAt,0,Number.MAX_SAFE_INTEGER)||!n(f.expiresAt,f.observedAt+1,f.observedAt+43200)||
  !n(f.observedAccountCostMicroUsd,0,20000000)||!n(f.parentReservedMicroUsd,1,1000000)||!n(f.maximumAdditionalMicroUsd,1,1000000)||
  f.parentReservedMicroUsd+f.maximumAdditionalMicroUsd>1000000||f.expiresAt<s.deadline||
  new Date(f.observedAt*1000).toISOString().slice(0,7)!==new Date(s.deadline*1000).toISOString().slice(0,7)||
  s.campaign!==p.adaptiveCampaign||encode(s.runtime)!==encode(p.runtime)||s.runtimeInventoryHash!==p.runtimeInventoryHash||s.validatorSourceHash!==p.validatorSourceHash||
  encode(s.controller)!==encode(p.controller)||encode(s.gateway)!==encode(p.gateway)||s.watchdog.functionVersion!==p.watchdog.functionVersion||s.watchdog.existingCampaigns.length!==0||
  e.budget.evidenceHash!==s.cost.evidenceHash||e.budget.deadline!==s.deadline||e.options.codeRevision!==s.runtime.codeRevision)
  throw Error('adaptive launch outside approved envelope');
 return e;
}
/** One bounded orchestration using existing REAL preparation/admission/registry/
 * activation adapters. No second implementation of scaling, funding or claims.
 * The opt-in SDK host supplies the evidence verifier; no default deployed route
 * or user-event field can replace this trusted capability. */
export function boundAdaptiveLaunch(raw:string,pin:string,ports:AdaptiveLaunchPorts,clock=()=>Math.floor(Date.now()/1000)){
 const envelope=parseAdaptiveLaunchEnvelope(raw,pin),p=envelope.profile,f=envelope.financial;
 const time=(floor=0)=>{const now=clock();if(!Number.isSafeInteger(now)||now<Math.max(floor,f.observedAt,envelope.budget.windowStart)||now>=Math.min(f.expiresAt,envelope.specification.deadline)||now-f.observedAt>43200)throw Error('adaptive launch evidence expired');return now;};
 return async(event:any,context:{invokedFunctionArn:string;functionVersion:string;awsRequestId:string},signal:AbortSignal)=>{
  signal.throwIfAborted();exact(event,['work','executionArn','enteredTime']);exact(context,['invokedFunctionArn','functionVersion','awsRequestId']);
  ports.diagnosticPhase?.('LAUNCH_IDENTITY');
  if(context.invokedFunctionArn!==envelope.invokerArn||context.functionVersion!==envelope.invokerArn.split(':').at(-1)||
   typeof context.awsRequestId!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(context.awsRequestId)||context.awsRequestId.length!==36||
   event.executionArn!==envelope.parentWorkflowExecutionArn||typeof event.enteredTime!=='string')throw Error('unbound adaptive launch invocation');
  const started=time(),entered=Date.parse(event.enteredTime)/1000,body=encode(event.work),work=parseScientificWorkV2(body,'execution');
  if(!Number.isFinite(entered)||entered>started||started-entered>30||work.experiment_id!==p.parentCampaign||work.configuration_hash!==envelope.configurationHash)
   throw Error('adaptive launch caller differs from deployment');
  // Trusted evidence callback receives a copy, never the live envelope.
  ports.diagnosticPhase?.('LAUNCH_SERVICE_EVIDENCE');await ports.verifyEvidence(structuredClone(envelope),signal);time(started);signal.throwIfAborted();
  ports.diagnosticPhase?.('LAUNCH_PARENT');
  const snapshot=await ports.parent.campaign.inspect(p.parentCampaign);
  if(adaptiveParentRegistrationIdentityHash(snapshot.registration)!==envelope.parentRegistrationIdentityHash||snapshot.registration.configurationHash!==envelope.configurationHash||
   snapshot.state.cancelled||snapshot.state.reservedMicroUsd!==f.parentReservedMicroUsd)throw Error('adaptive launch parent registration changed');
  ports.diagnosticPhase?.('LAUNCH_PREPARATION');
  const parent=cacheAdaptiveUpstreamVersions(ports.parent,signal);
  const prepared=await prepareAdaptiveScientificCampaign(body,envelope.options,envelope.specification,parent,ports.processor,signal,clock),
   manifest=JSON.parse(prepared.manifest),lineage=JSON.parse(prepared.artifacts['lineage.json']),controller=JSON.parse(prepared.artifacts['controller-scope.json']),
   definition=encode(adaptiveControllerCompletionWorkflow(controller,manifest.controllerHash,envelope.specification.scheduler,
    {functionArn:envelope.completionFunctionArn,parentCampaign:p.parentCampaign,timeoutSeconds:envelope.completionTimeoutSeconds}).definition);
  if(digest(definition)!==envelope.controllerWorkflowHash)throw Error('prepared workflow differs from deployment');
  ports.diagnosticPhase?.('LAUNCH_CONTROLLER_DEFINITION');
  const observed=await ports.transport.describe(envelope.controllerWorkflowArn,signal);
  // Step Functions may normalize object-key order when returning a definition.
  // Object order is not semantic JSON state, while array order and every value
  // remain significant. Compare the parsed definitions deeply so a harmless
  // service normalization cannot block a reviewed, exact workflow.
  if(observed.arn!==envelope.controllerWorkflowArn||observed.type!=='STANDARD'||observed.status!=='ACTIVE'||
   !isDeepStrictEqual(JSON.parse(observed.definition),JSON.parse(definition)))
   throw Error('deployed controller differs before funding');
  const binding:AdaptiveCompletionBinding={schemaVersion:'14B.adaptive-parent-binding.1',parentCampaign:p.parentCampaign,configurationHash:envelope.configurationHash,
   parentDigest:lineage.campaignDigest,parentRevision:lineage.campaignRevision,adaptiveCampaign:p.adaptiveCampaign,grantHash:manifest.intentHash,initialSessionHash:manifest.initialSessionHash,
   lineageHash:digest(prepared.artifacts['lineage.json']),runtimeHash:hash(p.runtime),runtimeInventoryHash:p.runtimeInventoryHash,validatorSourceHash:p.validatorSourceHash,
   inputDigest:adaptiveScientificInputDigest(body),workflowExecutionArn:envelope.parentWorkflowExecutionArn,producerImageDigest:envelope.producerImageDigest,deadline:envelope.specification.deadline,executionEnvironment:p.executionEnvironment},
   bindingRaw=encode(binding),review:AdaptiveAdmissionReview={schemaVersion:'14B.adaptive-admission-review.1',preparationHash:digest(prepared.manifest),bindingHash:digest(bindingRaw),
    budgetPlanHash:hash(envelope.budget),financialEvidenceHash:f.evidenceHash,month:new Date(f.observedAt*1000).toISOString().slice(0,7),observedAt:f.observedAt,expiresAt:f.expiresAt,
    observedAccountCostMicroUsd:f.observedAccountCostMicroUsd,parentReservedMicroUsd:f.parentReservedMicroUsd,maximumAdditionalMicroUsd:f.maximumAdditionalMicroUsd};
  const store=new AdaptiveScientificAdmissionStore(ports.db,ports.table,{body,options:envelope.options,specification:envelope.specification,prepared,bindingRaw,
   budget:envelope.budget,inlineRegistryCompletionArn:envelope.completionFunctionArn},
   encode(review),hash(review),parent,ports.processor,clock);
  ports.diagnosticPhase?.('LAUNCH_ADMISSION');time(started);await store.admit(signal);
  ports.diagnosticPhase?.('LAUNCH_REGISTRY');
  time(started);
  const loaded=await ports.registry.load(p.parentCampaign,signal);
  if(loaded.registryVersion!=='14B.adaptive-runtime-binding.2')throw Error('atomic inline runtime registry required');
  validateRegisteredAdaptiveBinding(p,loaded);
  // Only explicit NOT_READY is polled. No exception, unknown ACK or denied read is retried.
  ports.diagnosticPhase?.('LAUNCH_WATCHDOG');
  let ready=false;for(let probe=0;probe<13;probe++){
   const now=time(started),h=(await ports.db.send(new GetCommand({TableName:ports.table,Key:{pk:'WATCHDOG',sk:'HEALTH'},ConsistentRead:true}),{abortSignal:signal})).Item;
   if(h&&h.adaptive_scope_hash===manifest.watchdogHash&&h.adaptive_version==='14B.adaptive-watchdog.1'&&
    [h.last_success,h.adaptive_last_success].every(n=>Number.isSafeInteger(n)&&n>=now-90&&n<=now)){ready=true;break;}
   if(probe<12){await ports.sleep(5000,signal);signal.throwIfAborted();}
  }
  if(!ready)throw Error('adaptive watchdog readiness not established; grant remains disarmed');
  const startReview:AdaptiveStartReview={schemaVersion:'14B.adaptive-start-review.1',registryHash:loaded.registryHash,workflowArn:envelope.controllerWorkflowArn,
   workflowDefinitionHash:envelope.controllerWorkflowHash,invokerArn:envelope.invokerArn,completionTimeoutSeconds:envelope.completionTimeoutSeconds,
   financialEvidenceHash:f.evidenceHash,serviceBoundsHash:f.serviceBoundsHash,observedAt:f.observedAt,expiresAt:f.expiresAt},
   sessions=new AdaptiveSessionStore(ports.db,ports.table,ports.processor,binding.grantHash,clock),
   start=new AdaptiveControllerStartStore(ports.db,ports.table,p.parentCampaign,encode(startReview),hash(startReview),ports.registry,{parent:ports.parent.campaign,sessions},clock);
  ports.diagnosticPhase?.('LAUNCH_CONTROLLER_START');
  time(started);return startAdaptiveControllerOnce(start,body,{invokedFunctionArn:context.invokedFunctionArn,awsRequestId:context.awsRequestId},ports.transport,signal);
 };
}
