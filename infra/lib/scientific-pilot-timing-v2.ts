import assert from 'node:assert/strict';
import { contentHash } from './cloud-worker-contract.js';

export const MAX_SCIENTIFIC_PILOT_WINDOW_SECONDS = 14_400;
const dispatcherSeconds = 30;
const launchCallSeconds = 65;
const launchCount = 2;
const timingFields = [
  'campaign', 'configurationHash', 'unitsPerShard', 'unitSeconds', 'workerSeconds',
  'workerPreparationAndPublicationSeconds', 'executionCollectionWaitSeconds', 'executionLaunchWorkflowSeconds',
  'executionWaitSeconds', 'executionObserverSeconds', 'executionParentSeconds', 'parentSeconds',
] as const;

export interface ScientificPilotTimingInputV2 {
  campaign: string;
  configurationHash: string;
  unitsPerShard: number;
  unitSeconds: number;
  workerSeconds: number;
  workerPreparationAndPublicationSeconds: number;
  executionCollectionWaitSeconds: number;
  executionLaunchWorkflowSeconds: number;
  executionWaitSeconds: number;
  executionObserverSeconds: number;
  executionParentSeconds: number;
  parentSeconds: number;
}

/** Proves a proposed two-shard timing envelope. No per-trial or AWS bound is mutated. */
export function reviewScientificPilotTimingV2(input: ScientificPilotTimingInputV2) {
  assert(input && typeof input === 'object' && !Array.isArray(input));
  assert.deepEqual(Object.keys(input).sort(), [...timingFields].sort(), 'invalid pilot timing fields');
  assert.equal(typeof input.campaign, 'string');
  assert.equal(typeof input.configurationHash, 'string');
  assert.match(input.campaign, /^v2-pilot-[a-zA-Z0-9][a-zA-Z0-9_.-]{1,100}$/);
  assert.match(input.configurationHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(input.unitsPerShard, 44);
  assert.equal(input.unitSeconds, 120);
  const {
    unitsPerShard, unitSeconds, workerSeconds, workerPreparationAndPublicationSeconds,
    executionCollectionWaitSeconds, executionLaunchWorkflowSeconds, executionWaitSeconds,
    executionObserverSeconds, executionParentSeconds, parentSeconds,
  } = input;
  for (const v of [workerSeconds, workerPreparationAndPublicationSeconds,
    executionCollectionWaitSeconds, executionLaunchWorkflowSeconds, executionWaitSeconds,
    executionObserverSeconds, executionParentSeconds, parentSeconds])
    assert(Number.isSafeInteger(v) && v >= 1 && v <= MAX_SCIENTIFIC_PILOT_WINDOW_SECONDS, 'bounded pilot timing integers required');
  const serialWorkSeconds = unitsPerShard * unitSeconds;
  assert(workerSeconds >= serialWorkSeconds + workerPreparationAndPublicationSeconds,
    'worker does not contain all serial units and overhead');
  // The launch workflow admits two tasks sequentially, then collects their
  // accepted output. Observers see the aggregate only after collection.

  const watchdogSeconds = 60, stopGraceSeconds = 30;
  const collectionCallSeconds = 65, collectionCount = 48, collectionParentCutoffSeconds = 335;
  const observerCallSeconds = 30, observationCount = 64, companionSeconds = 210, parentMarginSeconds = 30;
  const latestStoppedSeconds = dispatcherSeconds + launchCount * launchCallSeconds +
    workerSeconds + watchdogSeconds + stopGraceSeconds;
  const earliestLastCollectionSeconds = (collectionCount - 1) * executionCollectionWaitSeconds;
  assert(earliestLastCollectionSeconds >= latestStoppedSeconds,
    'collector can exhaust funded calls before latest permissible STOPPED');
  const latestCollectionStartSeconds = latestStoppedSeconds + collectionCallSeconds + executionCollectionWaitSeconds;
  const latestAggregatePublicationSeconds = latestCollectionStartSeconds + collectionCallSeconds;
  assert(executionLaunchWorkflowSeconds >= latestAggregatePublicationSeconds,
    'launch workflow can expire before aggregate publication');
  assert(executionParentSeconds >= latestCollectionStartSeconds + collectionParentCutoffSeconds,
    'parent violates collector cutoff before latest aggregate');
  const earliestLastPollSeconds = (observationCount - 1) * executionWaitSeconds;
  assert(earliestLastPollSeconds >= latestAggregatePublicationSeconds,
    'observer can exhaust funded calls before latest aggregate publication');
  const latestPollStartSeconds = latestAggregatePublicationSeconds + observerCallSeconds + executionWaitSeconds;
  const latestHandoffSeconds = latestPollStartSeconds + observerCallSeconds;
  assert(executionObserverSeconds >= latestHandoffSeconds, 'observer execution ends before handoff can finish');
  assert(executionParentSeconds >= Math.max(
    latestPollStartSeconds + 270, latestHandoffSeconds + companionSeconds + parentMarginSeconds),
  'parent cannot preserve polling cutoff and companion margin');
  const parentMinimumSeconds = 30 + 5 * 900 + 6 * 30 + executionParentSeconds + 30;
  assert(parentSeconds >= parentMinimumSeconds, 'parent deadline cannot contain all stages and cancellation');
  return Object.freeze({
    ...input, collectionsPerExecution: collectionCount, observationsPerStage: observationCount, serialWorkSeconds,
    latestStoppedSeconds, earliestLastCollectionSeconds, latestCollectionStartSeconds, latestAggregatePublicationSeconds,
    earliestLastPollSeconds, latestPollStartSeconds, latestHandoffSeconds, parentMinimumSeconds,
    hash: contentHash(Buffer.from(JSON.stringify(Object.fromEntries(timingFields.map(k => [k, input[k]]))))),
    planningOnly: true as const,
  });
}

export interface ScientificPilotTimingBindingV2 {
  version: '14B.pilot-timing.2' | '14B.pilot-timing.3';
  timing: ScientificPilotTimingInputV2;
}

export function requireScientificPilotTimingV2(binding: ScientificPilotTimingBindingV2,
  campaign?: string, configurationHash?: string) {
  assert(binding && typeof binding === 'object' && !Array.isArray(binding));
  assert.deepEqual(Object.keys(binding).sort(), ['timing', 'version'], 'invalid pilot timing binding fields');
  assert(binding.version === '14B.pilot-timing.2' || binding.version === '14B.pilot-timing.3',
    'invalid pilot timing binding version');
  const reviewed = reviewScientificPilotTimingV2(binding.timing);
  if (campaign !== undefined) assert.equal(reviewed.campaign, campaign, 'foreign pilot timing campaign');
  if (configurationHash !== undefined)
    assert.equal(reviewed.configurationHash, configurationHash, 'foreign pilot timing configuration');
  return reviewed;
}

export function assertScientificPilotTimingMatchV2(plan: ScientificPilotTimingBindingV2 | undefined,
  campaign: ScientificPilotTimingBindingV2 | undefined, id: string, configurationHash: string): void {
  const digest = (binding: ScientificPilotTimingBindingV2 | undefined) => binding === undefined ? undefined
    : binding.version + ':' + requireScientificPilotTimingV2(binding, id, configurationHash).hash;
  assert.equal(digest(plan), digest(campaign), 'launch plan differs from funded pilot timing');
}
export function scientificPilotWorkerTimeoutV2(binding: ScientificPilotTimingBindingV2 | undefined,
  campaign: string, configurationHash: string, stage: string) {
  return binding === undefined || stage !== 'execution' ? 600
    : requireScientificPilotTimingV2(binding, campaign, configurationHash).workerSeconds;
}
/** The shard clock starts in its own launch call. The remaining allowance
 * includes ECS task startup, setup and publication under that same deadline. */
export function scientificPilotDispatchDeadlineV2(binding: ScientificPilotTimingBindingV2,
  campaign: string, configurationHash: string, slot: number, enteredAt: number, now: number, parentDeadline: number) {
  const timing = requireScientificPilotTimingV2(binding, campaign, configurationHash);
  if (!Number.isSafeInteger(enteredAt) || !Number.isSafeInteger(now) || enteredAt < 1 || now < enteredAt
    || !Number.isSafeInteger(slot) || slot < 0 || slot >= launchCount
    || parentDeadline !== enteredAt + timing.executionParentSeconds
    || now > enteredAt + dispatcherSeconds + (slot + 1) * launchCallSeconds)
    throw new Error('pilot shard launch outside the admitted window');
  return now + timing.workerSeconds;
}