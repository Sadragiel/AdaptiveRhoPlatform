import assert from 'node:assert/strict';
import {parseResearchFastPathCampaignContext} from './research-fast-path-campaign-context.js';
import {adaptiveParentRegistrationIdentityFromOperatorBudget,researchFastPathQualifiedRateIdV2} from './research-fast-path-adaptive-parent-binding.js';
import {estimateCampaignV2} from './scientific-campaign-v2.js';

const placeholder=/^(?:LOCAL_|PENDING|UNPUBLISHED|null$)/;

export interface FinalExecutionQualificationInput {
  context:unknown;
  operatorPacket:any;
  adaptiveEnvelope:unknown;
  adaptiveCoreCompletion:any;
  adaptiveLaunchCompletion:any;
  parentCompletion:any;
}

/** Final cross-plane gate. This is deliberately separate from historical
 * recovery scripts: the executable packet must bind every identity needed by
 * the scientific parent and adaptive child in one v2 context. */
export function qualifyFinalExecutionBindings(input:FinalExecutionQualificationInput){
  const context=parseResearchFastPathCampaignContext(input.context);
  assert.equal(context.schemaVersion,'research-fast-path.campaign-context.2');
  const binding=context.executionBinding!;
  const operator=input.operatorPacket?.plan;
  const budget=operator?.budget;
  const envelope=typeof input.adaptiveEnvelope==='string'?JSON.parse(input.adaptiveEnvelope):structuredClone(input.adaptiveEnvelope);
  assert(operator&&budget&&envelope,'complete operator packet and adaptive envelope');

  assert.equal(operator.executionName,context.campaignId,'operator execution campaign');
  assert.equal(budget.launch?.campaignId,context.campaignId,'operator launch campaign');
  assert.equal(budget.launch?.configurationHash,context.configurationHash,'operator configuration');
  assert.equal(budget.launch?.plan?.key,context.launchPlan.key,'operator launch-plan key');
  assert.equal(budget.launch?.plan?.version,context.launchPlan.versionId,'operator launch-plan version');
  assert.equal(budget.launch?.plan?.sha256,context.launchPlan.sha256,'operator launch-plan hash');
  assert(!placeholder.test(context.launchPlan.versionId),'executable context contains a launch-plan placeholder');

  assert.equal(binding.sharedRateId,researchFastPathQualifiedRateIdV2,'shared rate id');
  assert.equal(budget.rates?.id,binding.sharedRateId,'operator rate id');
  assert.equal(budget.launch?.rateId,binding.sharedRateId,'launch rate id');
  assert.equal(budget.launch?.observerPlan?.rateId,binding.sharedRateId,'observer rate id');
  assert.equal(binding.parentRegistrationIdentityHash,adaptiveParentRegistrationIdentityFromOperatorBudget(budget),
    'operator-derived parent registration identity');

  assert.equal(envelope.profile?.parentCampaign,context.campaignId,'capsule parent campaign');
  assert.equal(envelope.profile?.adaptiveCampaign,context.adaptiveCampaignId,'capsule adaptive campaign');
  assert.equal(envelope.configurationHash,context.configurationHash,'capsule configuration');
  assert.equal(envelope.parentRegistrationIdentityHash,binding.parentRegistrationIdentityHash,'capsule registration identity');
  const parentReservedMicroUsd=estimateCampaignV2(budget.envelope,budget.rates,envelope.financial?.observedAt).reservedMicroUsd;
  assert.equal(envelope.financial?.parentReservedMicroUsd,parentReservedMicroUsd,'capsule parent reservation differs from operator registration');
  assert.equal(envelope.financial?.maximumAdditionalMicroUsd,context.limits.adaptiveChildMicroUsd,'capsule adaptive reservation differs from approved bound');
  assert(parentReservedMicroUsd+envelope.financial.maximumAdditionalMicroUsd<=context.limits.combinedReservationMicroUsd,
    'capsule combined reservation exceeds approved bound');
  assert.equal(envelope.parentWorkflowExecutionArn,
    `arn:aws:states:us-east-1:${context.account}:execution:adaptive-rho-dev-scientific-v2:${binding.operatorExecutionName}`,
    'capsule parent execution');
  assert.equal(envelope.controllerWorkflowArn,binding.adaptiveControllerWorkflowArn,'capsule controller workflow');

  assert.equal(input.adaptiveCoreCompletion?.controllerWorkflowArn,binding.adaptiveControllerWorkflowArn,'adaptive-core completion');
  assert.equal(input.adaptiveCoreCompletion?.profile?.parentCampaign,context.campaignId,'adaptive-core parent campaign');
  assert.equal(input.adaptiveCoreCompletion?.profile?.adaptiveCampaign,context.adaptiveCampaignId,'adaptive-core campaign');
  assert.equal(input.adaptiveLaunchCompletion?.launchArn,binding.adaptiveLaunchArn,'adaptive-launch completion');
  assert.equal(input.parentCompletion?.adaptiveLaunchArn,binding.adaptiveLaunchArn,'parent workflow launch binding');
  assert.equal(input.parentCompletion?.parentArn,context.runtime.workflowVersions.parent,'parent workflow identity');

  assert.equal(binding.runtimeWindowSeconds,3600);assert.equal(binding.watchdogCalls,64);
  assert.equal(context.timing.maximumServiceWindowSeconds,3600);
  assert.equal(context.timing.minimumRemainingBeforePaidMutationSeconds,3000);
  assert.equal(context.limits.combinedReservationMicroUsd,999440);
  assert.equal(context.limits.adaptiveChildMicroUsd,167000);
  return Object.freeze({status:'PASS' as const,campaignId:context.campaignId,configurationHash:context.configurationHash,
    launchPlanVersionId:context.launchPlan.versionId,sharedRateId:binding.sharedRateId,
    parentRegistrationIdentityHash:binding.parentRegistrationIdentityHash,
    adaptiveLaunchArn:binding.adaptiveLaunchArn,adaptiveControllerWorkflowArn:binding.adaptiveControllerWorkflowArn,
    checks:30});
}
