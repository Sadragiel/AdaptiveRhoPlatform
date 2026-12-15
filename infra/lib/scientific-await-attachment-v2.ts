import { setTimeout as pause } from 'node:timers/promises';
import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ScientificStageV2 } from './scientific-work-contract-v2.js';

/** Read-only bounded startup race handling. Never attach, claim, retry launch,
 * swallow store errors or infer STOPPED. Caller discovered task ARN via metadata. */
export async function awaitScientificAttachmentV2(store: Pick<ScientificCampaignStoreV2, 'inspect'>,
  campaign: string, stage: ScientificStageV2, attempt: string, taskArn: string,
  configuration: string, deadline: number, signal: AbortSignal,
  clock = () => Math.floor(Date.now() / 1000),
  wait: (signal: AbortSignal) => Promise<void> = async s => { await pause(1000, undefined, { signal: s }); }) {
  for (let i = 0; i < 30; i++) {
    signal.throwIfAborted();
    const snapshot = await store.inspect(campaign), now = clock(); signal.throwIfAborted();
    const owner = snapshot.state.attempts.find(a => a.id === attempt);
    if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(deadline) || now >= deadline
      || now >= snapshot.state.deadline || snapshot.state.cancelled
      || snapshot.registration.configurationHash !== configuration || !owner || owner.stage !== stage || owner.stopped)
      throw new Error('inactive scientific attachment wait');
    if (owner.taskArn) {
      if (owner.taskArn !== taskArn) throw new Error('scientific attempt attached to another task');
      return;
    }
    if (i < 29) await wait(signal);
  }
  throw new Error('scientific attachment not observed within startup window');
}
