/** Synthetic money/time/account data; actual C# preparation validation. */
import {preparationFixture} from './adaptive-preparation.js';
import {prepareAdaptiveScientificCampaign} from '../../lib/adaptive-scientific-preparation.js';
import {adaptiveScientificInputDigest,type AdaptiveCompletionBinding} from '../../lib/adaptive-scientific-completion.js';
import {createCampaignV2,type CampaignEnvelopeV2} from '../../lib/scientific-campaign-v2.js';
import {scientificStagesV2} from '../../lib/scientific-work-contract-v2.js';
import type {AdaptiveAdmissionBudget} from '../../lib/adaptive-admission-budget.js';
import type {AdaptiveAdmissionReview} from '../../lib/adaptive-scientific-admission.js';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveGatewayCallsPerStart} from '../../lib/adaptive-worker-limits.js';
export const encode=(v:unknown)=>JSON.stringify(v),digest=(s:string)=>contentHash(Buffer.from(s)),hash=(v:unknown)=>digest(encode(v));
export const signal=new AbortController().signal;
export async function admissionFixture(callbackToken?:string){
 const f=await preparationFixture(),now=1001,image='sha256:'+'a'.repeat(64),workflow='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:admission-fixture';
 if(callbackToken!==undefined)f.body=encode({...JSON.parse(f.body),callback_token_hash:digest(callbackToken)});
 const envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
  stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:f.snapshot.registration.envelope.stages[s].imageDigest,taskDeadlineSeconds:1}])) as CampaignEnvelopeV2['stages'],stopGraceSeconds:1,overheadMicroUsd:1000,maximumMicroUsd:1000000};
 const rates={id:'SYNTHETIC_LOCAL_NOT_A_PRICE_QUOTE',validUntilEpochSeconds:4000,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1};
 const campaignId=f.snapshot.registration.campaignId,configurationHash=f.snapshot.registration.configurationHash;
 f.snapshot.registration={campaignId,configurationHash,envelope,rates,deadline:3000,registeredAt:1000,month:'1970-01'};
 f.snapshot.state=structuredClone(createCampaignV2(campaignId,envelope,rates,1000,3000));f.snapshot.revision=0;
 f.snapshot.canonical=encode({registration:f.snapshot.registration,state:f.snapshot.state});f.snapshot.digest=digest(f.snapshot.canonical);
 const budget:AdaptiveAdmissionBudget={schemaVersion:'14B.adaptive-admission-budget.1',evidenceHash:image,windowStart:now,deadline:f.spec.deadline,rates,
  lambdaGiBSecondMicroUsd:1,lambdaRequestMicroUsd:1,transitionMicroUsd:1,maximumTransitions:3*f.spec.maximumTicks+12,
  lambdas:Object.fromEntries(['controller','gateway','watchdog','completion','admission'].map(n=>[n,{calls:n==='controller'?8:n==='gateway'?f.spec.initial.maximumStarts*adaptiveGatewayCallsPerStart(f.spec.maximumSamples):
   n==='watchdog'?Math.ceil((f.spec.deadline-now+60+f.spec.runtime.stopGraceSeconds)/60)+2:n==='completion'?2:1,memoryMiB:128,timeoutSeconds:1,initializationSeconds:1}])) as AdaptiveAdmissionBudget['lambdas'],
  otherServices:{dynamodb:100,s3:100,kms:100,logs:100,network:100,retention:100}};
 f.spec.cost={evidenceHash:image,fixedMicroUsd:70000,perTickMicroUsd:100,perStartMicroUsd:1000,maximumMicroUsd:100000};
 const prepared=await prepareAdaptiveScientificCampaign(f.body,f.options,f.spec,f.ports,f.processor,signal,()=>now),m=JSON.parse(prepared.manifest),lineage=JSON.parse(prepared.artifacts['lineage.json']);
 const binding:AdaptiveCompletionBinding={schemaVersion:'14B.adaptive-parent-binding.1',parentCampaign:campaignId,configurationHash,parentDigest:f.snapshot.digest,parentRevision:0,
  adaptiveCampaign:f.spec.campaign,grantHash:m.intentHash,initialSessionHash:m.initialSessionHash,lineageHash:digest(prepared.artifacts['lineage.json']),runtimeHash:hash(f.spec.runtime),
  runtimeInventoryHash:f.spec.runtimeInventoryHash,validatorSourceHash:f.spec.validatorSourceHash,inputDigest:adaptiveScientificInputDigest(f.body),workflowExecutionArn:workflow,
  producerImageDigest:image,deadline:f.spec.deadline,executionEnvironment:'local-simulation'};
 const bindingRaw=encode(binding),review:AdaptiveAdmissionReview={schemaVersion:'14B.adaptive-admission-review.1',preparationHash:digest(prepared.manifest),bindingHash:digest(bindingRaw),
  budgetPlanHash:hash(budget),financialEvidenceHash:image,month:'1970-01',observedAt:now,expiresAt:2100,observedAccountCostMicroUsd:0,
  parentReservedMicroUsd:f.snapshot.state.reservedMicroUsd,maximumAdditionalMicroUsd:100000};
 const pk=`SCIENTIFIC_CAMPAIGN#${campaignId}`,row=(pk:string,sk:string,version:string,value:unknown,extra:any={})=>({pk,sk,version,canonical:encode(value),digest:hash(value),...extra});
 const rows:any[]=[row(pk,'STATE','14B.campaign-store.2',JSON.parse(f.snapshot.canonical),{revision:0}),
  row(pk,'WORKFLOW','14B.scientific-workflow.2',{campaignId,configurationHash,executionArn:workflow}),
  {pk:`ADMISSION#${campaignId}`,sk:'STATE',kind:'SCIENTIFIC_CAMPAIGN_V2',registration_hash:hash(f.snapshot.registration)},
  {pk:'MONTH#1970-01',sk:'EXECUTION_RESERVATIONS',reserved_micro_usd:f.snapshot.state.reservedMicroUsd},
  {pk:'EXECUTION_GLOBAL',sk:'CAPACITY',active:0}];
 for(const ref of lineage.dependencies)rows.push(row(pk,`STAGE_RESULT#${ref.stage}`,'14B.stage-result.2',{artifact:ref,inputDigest:image,validatorHash:image},{artifact_canonical:encode(ref)}));
 return {f,now,budget,prepared,binding,review,rows,pk,ak:`ADAPTIVE_CAMPAIGN#${f.spec.campaign}`,input:{body:f.body,options:f.options,specification:f.spec,prepared,bindingRaw,budget}};
}
