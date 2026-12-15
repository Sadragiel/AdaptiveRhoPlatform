import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificBoundWorkV2 as parseScientificWorkV2, ScientificStageV2 } from './scientific-work-contract-v2.js';
import { withEpochWorkerMonitor } from './epoch-worker-monitor.js';
import { scientificPilotWorkerTimeoutV2 } from './scientific-pilot-timing-v2.js';

/** Host supplies authenticated task identity and the original dispatch deadline.
 * Requires an acknowledged one-shot claim before entry; inspection cannot grant
 * permission to replay. No ECS writes, callbacks, acceptance or capacity release.
 * execute must honor AbortSignal (e.g. runBoundedProcess).
 */
export async function withScientificWorkerMonitorV2<T>(
  store: Pick<ScientificCampaignStoreV2, 'inspect' | 'inspectWorkerClaim'>,
  body: string, stage: ScientificStageV2, attempt: string, taskArn: string,
  taskDeadline: number, parent: AbortSignal, execute: (signal: AbortSignal) => Promise<T>,
  clock = () => Math.floor(Date.now() / 1000)): Promise<T> {
  parent.throwIfAborted();
  const work = parseScientificWorkV2(body, stage), initial = await store.inspect(work.experiment_id), now = clock();
  const { envelope } = initial.registration;
  const limit = envelope.stages[stage].taskDeadlineSeconds;
  const maximum = scientificPilotWorkerTimeoutV2(envelope.pilotTiming, work.experiment_id, work.configuration_hash, stage);
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(taskDeadline)
    || taskDeadline <= now || taskDeadline > initial.state.deadline || taskDeadline - now > limit
    || !Number.isSafeInteger(limit) || limit < 1 || limit > maximum) throw new Error('invalid worker deadline');
  const signal = AbortSignal.any([parent, AbortSignal.timeout((taskDeadline - now) * 1000)]);
  const check = async () => {
    signal.throwIfAborted();
    const before = await store.inspect(work.experiment_id);
    await store.inspectWorkerClaim(body, stage, attempt, taskArn);
    const after = await store.inspect(work.experiment_id), current = clock();
    const owner = after.state.attempts.find(a => a.id === attempt);
    if (!Number.isSafeInteger(current) || current < now || current >= taskDeadline || current >= after.state.deadline
      || after.state.cancelled || after.registration.configurationHash !== work.configuration_hash
      || after.registration.campaignId !== work.experiment_id || !owner || owner.stage !== stage
      || owner.taskArn !== taskArn || owner.stopped || before.revision !== after.revision
      || before.digest !== after.digest || before.canonical !== after.canonical
      || after.registration.envelope.stages[stage].taskDeadlineSeconds !== limit)
      throw new Error('scientific worker no longer active');
    signal.throwIfAborted();
  };
  return withEpochWorkerMonitor(check, signal, execute);
}
