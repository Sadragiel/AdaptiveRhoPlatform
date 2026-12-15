import { WorkIdentity, validateIdentity, workKey } from './cloud-worker-contract.js';
import { ExecutionEnvelope, RateSnapshot, estimateEnvelope } from './execution-envelope.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

export interface EpochEnvelopeInput {
  work: WorkIdentity; envelope: ExecutionEnvelope; rates: RateSnapshot; deadline: number;
}

/** Pure preparation only. Does not register an admission, charge a ledger or launch a task.
 * The host must atomically bind this plan to a campaign ledger and repeat live safety gates. */
export function prepareEpochWork(canonicalPlan: string, expectedWireHash: string, input: EpochEnvelopeInput, now: number) {
  const plan = parseEpochWorkPlan(canonicalPlan, expectedWireHash);
  validateIdentity(input.work);
  const estimate = estimateEnvelope(input.envelope, input.rates, now);
  if (input.work.taskClass !== 'execution' || input.work.experimentId !== plan.experiment_id
    || input.work.configurationHash !== plan.configuration_hash || plan.deadline_unix_seconds !== input.deadline
    || plan.maximum_total_starts > input.envelope.maxTaskStarts
    || plan.maximum_concurrent_workers > input.envelope.maxConcurrentTasks
    || now + estimate.billableSecondsPerStart > input.deadline)
    throw new Error('epoch plan exceeds or differs from the reviewed envelope');
  return Object.freeze({ schema_version: '14B.prepared-epoch.1' as const,
    campaign_id: plan.campaign_id, experiment_id: plan.experiment_id, epoch_id: plan.epoch_id,
    work_key: workKey(input.work), canonical_plan: canonicalPlan, wire_plan_hash: expectedWireHash,
    envelope_hash: estimate.envelopeHash, reserved_micro_usd: estimate.reservedMicroUsd,
    // Logical work identities; these are not ECS commands, task slots or permission grants.
    partitions: Object.freeze(Array.from({ length: plan.logical_partitions }, (_, i) => i)),
    desired_workers: plan.desired_workers });
}
