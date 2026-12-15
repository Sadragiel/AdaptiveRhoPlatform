/** Production construction of the three non-CloudFormation release effects.
 * The source is immutable JSON; dynamic ARNs/versions come only from durable
 * predecessor readbacks. Construction performs no AWS calls. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {ReleaseGroupContext} from '../../lib/adaptive-release-group.js';
import {adaptiveParentRegistrationIdentityHash,type AdaptiveLaunchEnvelope} from '../../lib/adaptive-launch-coordinator.js';
import {adaptiveLaunchDeploymentCapsule,adaptiveLaunchSelf} from '../../lib/adaptive-launch-capsule.js';
import {adaptiveLaunchServiceVolume,type AdaptiveServiceReview} from '../../lib/adaptive-launch-evidence.js';
import {parseScientificUpstreamProfileV2,scientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {BindingReleaseInput} from './adaptive-binding-release-ports.js';
import type {UpstreamIamReleaseInput} from './scientific-upstream-iam-release-ports.js';
import type {ReleasePhaseInput} from './adaptive-release-phase-factory.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import {createLaunchCapsuleAuxiliaryPorts,createScientificLaunchPlanAuxiliaryPorts,createScientificRoutingAuxiliaryPorts,resolveLaunchCapsuleReference,resolveScientificLaunchPlanReference} from './adaptive-release-auxiliary-ports.js';
import type {AdaptiveScientificPreparation} from '../../lib/adaptive-scientific-preparation.js';
import {renewAdaptiveLaunchBindingPlanDeadline} from '../../lib/adaptive-operational-binding.js';

const encode=(value:unknown)=>JSON.stringify(value),digest=(raw:string)=>contentHash(Buffer.from(raw));
export interface AdaptiveReleaseMilestoneSource {
  schemaVersion:'14B.adaptive-release-milestone-source.2';account:string;launchPlanRaw:string;upstreamProfile:ScientificUpstreamProfileV2;
  parentWorkflowExecutionArn:string;
  parentRegistration:{campaignId:string;configurationHash:string;envelope:unknown;rates:unknown;deadline:number};
  /** Only fields that are knowable before deployment. Runtime inventory and
   * qualified host identities are copied from the disabled-hosts predecessor. */
  specification:Omit<AdaptiveScientificPreparation,'runtime'|'runtimeInventoryHash'|'validatorSourceHash'|'controller'|'gateway'|'watchdog'>;
  options:AdaptiveLaunchEnvelope['options'];budget:AdaptiveLaunchEnvelope['budget'];
  financialEvidenceRaw:string;
  financial:Omit<AdaptiveLaunchEnvelope['financial'],'evidenceHash'|'serviceBoundsHash'>;
  installed:{hostCodeHash:string;hostRuntimeManifestHash:string;ratesEvidenceHash:string};
}
export interface AdaptiveReleaseMilestoneHistory {
  input(phase:ReleasePhase):ReleasePhaseInput;
  readback(phase:ReleasePhase):{qualified:any;retained:any};
}
function validateSource(raw:AdaptiveReleaseMilestoneSource){
  const s=structuredClone(raw);assert.equal(s.schemaVersion,'14B.adaptive-release-milestone-source.2');assert.match(s.account,/^\d{12}$/);
  assert.equal(encode(JSON.parse(s.launchPlanRaw)),s.launchPlanRaw,'launch plan is not canonical');
  s.upstreamProfile=parseScientificUpstreamProfileV2(encode(s.upstreamProfile),digest(encode(s.upstreamProfile)));
  assert.equal(s.upstreamProfile.account,s.account);assert.equal(s.upstreamProfile.campaignId,JSON.parse(s.launchPlanRaw).campaignId);
  assert.equal(encode(JSON.parse(s.financialEvidenceRaw)),s.financialEvidenceRaw,'financial evidence is not canonical');
  for(const value of Object.values(s.installed))assert.match(value,/^sha256:[a-f0-9]{64}$/);
  return s;
}
/** ReleaseGroupContext is produced only after progressAdaptiveReleaseGroup has
 * validated the exact selected/external boundary, historical completion chain
 * and adopted receipts. This selector must not infer completion from inputs or
 * live resources; it accepts only one of those coordinator-owned receipts. */
export function requireControllerBindingMilestone(context:ReleaseGroupContext){
  const completion=context.completed['controller-binding']??context.historicalCompleted['controller-binding'];
  assert(completion,'controller binding incomplete');return completion;
}
export function requireUpstreamIamMilestone(context:ReleaseGroupContext){
  const completion=context.completed['upstream-iam']??context.historicalCompleted['upstream-iam'];
  assert(completion,'upstream IAM incomplete');return completion;
}
export function createAdaptiveReleaseProductionMilestones(raw:AdaptiveReleaseMilestoneSource,history:AdaptiveReleaseMilestoneHistory,
  call:ReleaseAwsCall,now:()=>number){
  const source=validateSource(raw),bucket='<ACCOUNT_ARTIFACT_BUCKET>';
  const plan=async(_context:ReleaseGroupContext)=>{
    const parsed=JSON.parse(source.launchPlanRaw),payloadHash=digest(source.launchPlanRaw),key=`scientific-v2/launch-plans/${parsed.campaignId}/${payloadHash.slice(7)}.json`;
    return {payloadHash,identityHash:releaseHash({bucket,key}),ports:createScientificLaunchPlanAuxiliaryPorts({account:source.account,raw:source.launchPlanRaw},call,now)};
  };
  const buildLaunch=(context:ReleaseGroupContext)=>{
    // A continuation can start after controller-binding. The release-group
    // coordinator has already verified the exact external receipt, complete
    // historical plan/receipt chain and any adopted predecessor receipts
    // before exposing historicalCompleted here. Do not require the phase to be
    // repeated merely to reconstruct the immutable launch capsule.
    requireControllerBindingMilestone(context);
    const input=history.input('controller-binding') as BindingReleaseInput,readback=history.readback('controller-binding').qualified;
    assert.equal(input.account,source.account);assert.equal(source.parentRegistration.deadline,source.specification.deadline);
    assert.equal((source.budget as any).deadline,source.specification.deadline);
    const p=renewAdaptiveLaunchBindingPlanDeadline(input.plan,source.specification.deadline),workflow=readback?.workflow;
    assert(workflow?.stateMachineArn&&typeof workflow.definition==='string','qualified controller workflow missing');
    assert.equal(p.profile.parentCampaign,source.parentRegistration.campaignId);assert.equal(p.profile.adaptiveCampaign,source.specification.campaign);
    const specification:AdaptiveScientificPreparation={...structuredClone(source.specification),runtime:structuredClone(p.profile.runtime),
      runtimeInventoryHash:p.profile.runtimeInventoryHash,validatorSourceHash:p.profile.validatorSourceHash,
      controller:structuredClone(p.profile.controller),gateway:structuredClone(p.profile.gateway),
      watchdog:{functionVersion:p.profile.watchdog.functionVersion,existingCampaigns:[]}};
    const financialEvidenceHash=digest(source.financialEvidenceRaw),withoutReview:Omit<AdaptiveLaunchEnvelope,'invokerArn'>={
      schemaVersion:'14B.adaptive-launch-envelope.1',profile:structuredClone(p.profile),configurationHash:source.parentRegistration.configurationHash,
      parentRegistrationIdentityHash:adaptiveParentRegistrationIdentityHash(source.parentRegistration),producerImageDigest:input.hostImage,
      parentWorkflowExecutionArn:source.parentWorkflowExecutionArn,controllerWorkflowArn:workflow.stateMachineArn,
      controllerWorkflowHash:releaseHash(JSON.parse(workflow.definition)),completionFunctionArn:p.completionFunctionArn,
      completionTimeoutSeconds:p.completionTimeoutSeconds,specification,options:structuredClone(source.options),
      budget:structuredClone(source.budget),financial:{...structuredClone(source.financial),evidenceHash:financialEvidenceHash,serviceBoundsHash:releaseHash('PENDING_SERVICE_REVIEW')}
    };
    const provisional={...withoutReview,invokerArn:adaptiveLaunchSelf} as AdaptiveLaunchEnvelope,service:Omit<AdaptiveServiceReview,'invokerArn'>={
      schemaVersion:'14B.adaptive-service-review.1',kind:'operational-allowances-not-invoice-ceiling',parentCampaign:p.profile.parentCampaign,
      adaptiveCampaign:p.profile.adaptiveCampaign,configurationHash:withoutReview.configurationHash,registryProfileHash:releaseHash(p.profile),
      hostCodeHash:source.installed.hostCodeHash,hostRuntimeManifestHash:source.installed.hostRuntimeManifestHash,budgetHash:releaseHash(withoutReview.budget),
      ratesEvidenceHash:source.installed.ratesEvidenceHash,controllerWorkflowHash:withoutReview.controllerWorkflowHash,
      completionFunctionArn:p.completionFunctionArn,deployedLambdaProfiles:structuredClone(withoutReview.budget.lambdas),
      volume:adaptiveLaunchServiceVolume(provisional),otherServices:structuredClone(withoutReview.budget.otherServices),
      observedAt:source.financial.observedAt,expiresAt:source.financial.expiresAt
    };
    const serviceRaw=encode(service),reviewedEnvelope:Omit<AdaptiveLaunchEnvelope,'invokerArn'>={...withoutReview,
      financial:{...withoutReview.financial,serviceBoundsHash:digest(serviceRaw)}},
      capsuleRaw=encode(adaptiveLaunchDeploymentCapsule(reviewedEnvelope,source.financialEvidenceRaw,serviceRaw)),payloadHash=digest(capsuleRaw),
      key=`adaptive-launch/${p.profile.parentCampaign}/${payloadHash.slice(7)}.json`;
    return {payloadHash,identityHash:releaseHash({bucket,key}),capsuleRaw,campaignId:p.profile.parentCampaign};
  };
  const launch=async(context:ReleaseGroupContext)=>{const built=buildLaunch(context);return {payloadHash:built.payloadHash,identityHash:built.identityHash,
    ports:createLaunchCapsuleAuxiliaryPorts({account:source.account,campaignId:built.campaignId,raw:built.capsuleRaw},call,now)};};
  const routing=async(context:ReleaseGroupContext)=>{
    requireUpstreamIamMilestone(context);const input=history.input('upstream-iam') as UpstreamIamReleaseInput;
    assert.equal(input.account,source.account);const row=scientificUpstreamRegistryItemV2(input.profile,input.binding);
    return {payloadHash:releaseHash(row),identityHash:releaseHash({table:'adaptive-rho-dev-control-metadata',pk:row.pk,sk:row.sk}),
      ports:createScientificRoutingAuxiliaryPorts({profile:input.profile,row},call,now)};
  };
  const resolveUpstreamProfile=async()=>({...structuredClone(source.upstreamProfile),plan:await resolveScientificLaunchPlanReference({account:source.account,raw:source.launchPlanRaw},call)});
  const resolveLaunchBinding=async(context:ReleaseGroupContext)=>{const built=buildLaunch(context),reference=await resolveLaunchCapsuleReference({account:source.account,campaignId:built.campaignId,raw:built.capsuleRaw},call);
    return {reference,capsuleRaw:built.capsuleRaw};};
  /** Pure preview used by immutable local proposal builders. It computes the
   * exact capsule bytes and identity without invoking an AWS adapter. */
  const previewLaunch=(context:ReleaseGroupContext)=>buildLaunch(context);
  return {plan,launch,routing,resolveUpstreamProfile,resolveLaunchBinding,previewLaunch};
}
