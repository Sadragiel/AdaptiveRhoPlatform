import {contentHash} from './cloud-worker-contract.js';
import {inspectScientificBudgetEvidenceV2,inspectScientificCycleCostV2} from './scientific-budget-evidence-v2.js';
import {adaptiveGatewayCallsPerStart} from './adaptive-worker-limits.js';
import {distinguishedPointRequestVolumeV2} from './scientific-request-volume-v2.js';
import {adaptiveLambdaServices,adaptiveOtherServices} from './adaptive-admission-budget.js';
import type {AdaptiveLaunchEnvelope} from './adaptive-launch-coordinator.js';

const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v)));
const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid adaptive evidence fields');};
const isHash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
/** Explicit finite caller inventory. SDK command caps are defensive ceilings,
 * not billable DynamoDB units; the latter remain reviewed operational allowances.
 * No claim of a hard invoice ceiling, bounded AWS startup, or abuse protection. */
export function adaptiveLaunchServiceVolume(e:AdaptiveLaunchEnvelope){
 const s=e.specification,window=s.deadline-e.budget.windowStart;
 if(!Number.isSafeInteger(window)||window<1||window>57600)throw Error('invalid adaptive service window');
 const calls={controller:s.maximumTicks,gateway:s.initial.maximumStarts*adaptiveGatewayCallsPerStart(s.maximumSamples),
  watchdog:Math.ceil((window+60+s.runtime.stopGraceSeconds)/60)+2,completion:2,admission:1};
 // A later adaptive epoch may increase RestartLimit; the worker always clamps
 // lease attempts to 3, so the initial setting is not a campaign-wide ceiling.
 const dp=distinguishedPointRequestVolumeV2(e.options.settings.walk_count,s.initial.logicalPartitions,3,s.initial.maximumStarts);
 return {schemaVersion:'14B.adaptive-service-volume.1',calls,maximumTransitions:3*s.maximumTicks+12,readinessProbesPerLaunch:13,
  describeControllerAttempts:2,startControllerAttempts:1,callbackAttempts:1,
  maximumHostSdkAttempts:512*calls.controller+64*calls.gateway+320*calls.watchdog+512*calls.completion+1024*calls.admission,
  maximumWorkerArtifactGets:2*s.initial.maximumStarts,maximumWorkerArtifactPuts:s.initial.maximumStarts,distinguishedPoints:dp,
  semantics:'pinned-one-campaign-cooperative-callers',invoiceCeilingGuaranteed:false};
}
export interface AdaptiveServiceReview {
 schemaVersion:'14B.adaptive-service-review.1';kind:'operational-allowances-not-invoice-ceiling';
 parentCampaign:string;adaptiveCampaign:string;configurationHash:string;registryProfileHash:string;hostCodeHash:string;hostRuntimeManifestHash:string;
 budgetHash:string;ratesEvidenceHash:string;controllerWorkflowHash:string;invokerArn:string;completionFunctionArn:string;
 deployedLambdaProfiles:AdaptiveLaunchEnvelope['budget']['lambdas'];volume:ReturnType<typeof adaptiveLaunchServiceVolume>;
 otherServices:AdaptiveLaunchEnvelope['budget']['otherServices'];observedAt:number;expiresAt:number;
}
/** A trusted immutable review is prepared by preflight and explicitly included
 * in a NEW paid-run approval. Worker/event JSON cannot supply or replace it.
 * This verifier checks integrity/arithmetic/freshness, NOT human authorization. */
export function verifyAdaptiveLaunchEvidence(e:AdaptiveLaunchEnvelope,financialRaw:string,serviceRaw:string,
 installed:{hostCodeHash:string;hostRuntimeManifestHash:string},now:number){
 if(Buffer.byteLength(financialRaw)>65536||Buffer.byteLength(serviceRaw)>32768||
  contentHash(Buffer.from(financialRaw))!==e.financial.evidenceHash||contentHash(Buffer.from(serviceRaw))!==e.financial.serviceBoundsHash)throw Error('adaptive evidence pin mismatch');
 const financial=JSON.parse(financialRaw),review=JSON.parse(serviceRaw) as AdaptiveServiceReview;
 const cycle=financial.schemaVersion==='14B.adaptive-financial-evidence.2';
 exact(financial,['schemaVersion','observedAt','account','dev',...(cycle?['cycleReview']:[])]);
 exact(review,['schemaVersion','kind','parentCampaign','adaptiveCampaign','configurationHash','registryProfileHash','hostCodeHash','hostRuntimeManifestHash',
  'budgetHash','ratesEvidenceHash','controllerWorkflowHash','invokerArn','completionFunctionArn','deployedLambdaProfiles','volume','otherServices','observedAt','expiresAt']);
 exact(installed,['hostCodeHash','hostRuntimeManifestHash']);
 const f=e.financial,b=e.budget,v=adaptiveLaunchServiceVolume(e);
 if(encode(financial)!==financialRaw||encode(review)!==serviceRaw||(!cycle&&financial.schemaVersion!=='14B.adaptive-financial-evidence.1')||financial.observedAt!==f.observedAt||
  review.schemaVersion!=='14B.adaptive-service-review.1'||review.kind!=='operational-allowances-not-invoice-ceiling'||
  review.parentCampaign!==e.profile.parentCampaign||review.adaptiveCampaign!==e.profile.adaptiveCampaign||review.configurationHash!==e.configurationHash||review.registryProfileHash!==hash(e.profile)||
  !isHash(installed.hostCodeHash)||!isHash(installed.hostRuntimeManifestHash)||review.hostCodeHash!==installed.hostCodeHash||review.hostRuntimeManifestHash!==installed.hostRuntimeManifestHash||
  review.budgetHash!==hash(b)||review.ratesEvidenceHash!==b.evidenceHash||review.controllerWorkflowHash!==e.controllerWorkflowHash||review.invokerArn!==e.invokerArn||review.completionFunctionArn!==e.completionFunctionArn||
  encode(review.volume)!==encode(v)||encode(review.deployedLambdaProfiles)!==encode(b.lambdas)||encode(review.otherServices)!==encode(b.otherServices)||
  !Number.isSafeInteger(review.observedAt)||!Number.isSafeInteger(now)||review.observedAt>now||review.observedAt<f.observedAt||review.expiresAt!==f.expiresAt||now>=review.expiresAt||now-f.observedAt>43200)
  throw Error('adaptive service evidence differs from installed envelope');
 const assessed=cycle?inspectScientificCycleCostV2(financial.cycleReview,financial.account,financial.dev,
  e.profile.parentCampaign,now,f.parentReservedMicroUsd+f.maximumAdditionalMicroUsd):undefined;
 const account=assessed?.account??inspectScientificBudgetEvidenceV2(financial.account,'account',now,43200);
 const dev=assessed?.dev??inspectScientificBudgetEvidenceV2(financial.dev,'dev',now,43200);
 if(account.actualMicroUsd!==f.observedAccountCostMicroUsd||account.actualMicroUsd+f.parentReservedMicroUsd+f.maximumAdditionalMicroUsd>account.limitMicroUsd||
  dev.actualMicroUsd+f.parentReservedMicroUsd+f.maximumAdditionalMicroUsd>dev.limitMicroUsd)throw Error('adaptive budget evidence insufficient');
 // Require the real container memory/time envelope, not old 128MiB/1s test prices.
 const timeFloor={controller:e.specification.scheduler.taskTimeoutSeconds,gateway:15,watchdog:55,completion:e.completionTimeoutSeconds,admission:120};
 for(const name of adaptiveLambdaServices){const l=b.lambdas[name];
  if(!l||!Number.isSafeInteger(l.calls)||l.calls<v.calls[name]||l.memoryMiB<512||l.timeoutSeconds<timeFloor[name]||l.initializationSeconds<1)
   throw Error('adaptive deployed host allocation insufficient');
 }
 if(b.maximumTransitions<v.maximumTransitions||adaptiveOtherServices.some(n=>!Number.isSafeInteger(b.otherServices[n])||b.otherServices[n]<1))throw Error('adaptive overhead allocation absent');
 return Object.freeze({schemaVersion:'14B.adaptive-evidence-verified.1',financialEvidenceHash:f.evidenceHash,serviceReviewHash:f.serviceBoundsHash,
  verifiedAt:now,volume:v,invoiceCeilingGuaranteed:false,launchAuthorized:false,
  limitations:['AWS startup/stop/initialization timing is an allowance, not a service guarantee.','DynamoDB/log/network/retention costs are explicit operational allocations, not enforced billable-unit quotas.',
   'Only one approved workflow and pinned workers; unrelated invocations/activity, indefinite retention and tax are outside this experiment allocation.']});
}
