import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ScientificStageV2, parseScientificWorkV2 } from './scientific-work-contract-v2.js';

/** Trusted controller port only. It MUST disable transport retries. No worker
 * callback rights, queue deletion, automatic retries or launch authority. */
export async function sendScientificCallbackV2(store: Pick<ScientificCampaignStoreV2, 'claimStageCallback' | 'inspect'>,
  body: string, stage: ScientificStageV2, executionArn: string,
  port: { sendSuccess(taskToken: string, output: string, signal: AbortSignal): Promise<void> }, signal: AbortSignal,
  clock = () => Math.floor(Date.now() / 1000)) {
  signal.throwIfAborted();
  const work = parseScientificWorkV2(body, stage);
  const artifact = await store.claimStageCallback(body, stage, executionArn);
  signal.throwIfAborted();
  const current = await store.inspect(work.experiment_id);
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0 || current.state.cancelled || now >= current.state.deadline
    || current.registration.configurationHash !== work.configuration_hash) throw new Error('callback campaign inactive');
  signal.throwIfAborted();
  try { await port.sendSuccess(work.taskToken, JSON.stringify(artifact), signal); }
  catch { throw new Error('scientific callback unconfirmed; reconcile workflow, do not resend'); }
  return { acknowledged: true as const, artifact };
}
