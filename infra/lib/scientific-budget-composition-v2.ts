import { estimateCampaignV2, type CampaignEnvelopeV2 } from './scientific-campaign-v2.js';
import type { RateSnapshot } from './execution-envelope.js';
import { allocateValidatorBudgetV2, type ValidatorBudgetV2 } from './scientific-validator-budget-v2.js';
import { allocateObserverBudgetV2 } from './scientific-observer-budget-v2.js';
import { priceLaunchAdmissionV2, type LaunchAdmissionV2 } from './scientific-launch-admission-v2.js';
import { checkFinalizerWorkerWindowV2, checkFinalizerProfileV2 } from './scientific-finalizer-profile-v2.js';
import { checkScientificCampaignTimingV2 } from './scientific-smoke-timing-v2.js';
import { reviewScientificRegistrationWindowV2 } from './scientific-registration-window-v2.js';

/** Offline arithmetic review ONLY. A reserve is not a measured cost, an AWS
 * invoice ceiling, proof of request-volume bounds, or permission to fund/run.
 * Children share the single campaign overhead; never sum their reservations
 * again on top of the campaign total. No clients, persistence, or mutation. */
export function reviewScientificBudgetCompositionV2(input: {
  envelope: CampaignEnvelopeV2; rates: RateSnapshot; now: number;
  validator: ValidatorBudgetV2; launch: LaunchAdmissionV2;
  observerAvailableMicroUsd: number; remainingServicesMicroUsd: number;
}) {
  const { envelope, rates, now, validator, launch, observerAvailableMicroUsd, remainingServicesMicroUsd } = input;
  for (const n of [observerAvailableMicroUsd, remainingServicesMicroUsd])
    if (!Number.isSafeInteger(n) || n < 1 || n > 1_000_000) throw Error('invalid overhead allocation');
  if (launch.deadline <= now || rates.validUntilEpochSeconds < launch.deadline)
    throw Error('campaign exceeds rate window');
  const {short: smokeTiming, pilot}=checkScientificCampaignTimingV2(envelope,launch.campaignId,launch.configurationHash);
  reviewScientificRegistrationWindowV2(now, launch.deadline, pilot?.parentSeconds);
  const observer = launch.observerPlan;
  if (validator.functionArn.split(':')[4] !== launch.controllerArn.split(':')[4]
    || validator.finalizer.functionArn.split(':')[4] !== launch.controllerArn.split(':')[4]
    || validator.rateId !== launch.rateId || observer.rateId !== launch.rateId
    || rates.id !== launch.rateId || validator.rateValidUntil !== launch.rateExpiry
    || observer.rateValidUntil !== launch.rateExpiry || rates.validUntilEpochSeconds !== launch.rateExpiry
    || validator.microUsdPerGiBSecond !== launch.microUsdPerGiBSecond
    || observer.microUsdPerGiBSecond !== launch.microUsdPerGiBSecond
    || validator.microUsdPerRequest !== launch.microUsdPerRequest
    || observer.microUsdPerRequest !== launch.microUsdPerRequest
    || observer.microUsdPerTransition !== launch.microUsdPerTransition)
    throw Error('inconsistent budget identity or rates');
  if (observerAvailableMicroUsd + remainingServicesMicroUsd !== validator.otherOverheadMicroUsd)
    throw Error('overhead allocations are not disjoint');
  const campaign = estimateCampaignV2(envelope, rates, now);
  const validation = allocateValidatorBudgetV2(validator, envelope.overheadMicroUsd, launch.deadline);
  const observation = allocateObserverBudgetV2(observer, observerAvailableMicroUsd, launch.deadline);
  const launching = priceLaunchAdmissionV2(launch);
  if (launching.reservedMicroUsd + launch.otherServicesMicroUsd > remainingServicesMicroUsd)
    throw Error('launch and remaining services exceed allocation');
  checkFinalizerWorkerWindowV2(validator.finalizer, envelope);
  const timing = checkFinalizerProfileV2(validator.finalizer, validator.timeoutSeconds, validator.billedInitAllowanceSeconds);

  return Object.freeze({
    reviewKind: 'configured-reserve-arithmetic-only', fundingAuthorized: false,
    invoiceCeilingGuaranteed: false, requestVolumeAuditComplete: false,
    campaignReservedMicroUsd: campaign.reservedMicroUsd,
    workerReservedMicroUsd: campaign.reservedMicroUsd - envelope.overheadMicroUsd,
    overheadMicroUsd: envelope.overheadMicroUsd,
    validatorAndFinalizerMicroUsd: validation.allocatedMicroUsd,
    observerMicroUsd: observation.reservedMicroUsd,
    controllerAndLaunchMicroUsd: launching.reservedMicroUsd,
    otherServicesAllowanceMicroUsd: launch.otherServicesMicroUsd,
    remainingServicesHeadroomMicroUsd: remainingServicesMicroUsd - launching.reservedMicroUsd - launch.otherServicesMicroUsd,
    overheadHeadroomMicroUsd: envelope.overheadMicroUsd - validation.allocatedMicroUsd - validator.otherOverheadMicroUsd,
    capHeadroomMicroUsd: envelope.maximumMicroUsd - campaign.reservedMicroUsd,
    workerLifecycleAllowanceSeconds: campaign.maximumBillableSecondsPerAttempt,
    finalizerStageAllowanceSeconds: timing.stageSeconds,
    smokeStageAllowanceSeconds: smokeTiming.totalSeconds,
  });
}
