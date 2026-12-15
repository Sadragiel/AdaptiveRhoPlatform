import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificWorkV2, parseStageArtifactV2, ScientificStageV2, StageArtifactV2 } from './scientific-work-contract-v2.js';
import { sendScientificCallbackV2 } from './scientific-callback-v2.js';

type Store = Pick<ScientificCampaignStoreV2, 'inspect' | 'inspectWorkflow' | 'acceptStageResult' |
  'acceptExecutionAggregate' | 'claimStageCallback'>;
type Acceptance = Parameters<ScientificCampaignStoreV2['acceptExecutionAggregate']>[2];
/** Trusted controller composition for fixed successful smoke attempts only.
 * No launch, release, retry, queue acknowledgement or fallback validator. The
 * host must supply independent semantic validation, not a worker's verified flag.
 * On uncertain commit/send, reconcile durable state; do not replay this function. */
export async function finalizeScientificStageV2(store: Store, body: string, stage: ScientificStageV2,
  proposed: StageArtifactV2, executionArn: string,
  ports: { acceptance: Acceptance;
    observe(taskArn: string, signal: AbortSignal): Promise<{ taskArn: string; lastStatus: string; exitCode: number }>;
    sendSuccess(token: string, output: string, signal: AbortSignal): Promise<void> },
  signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000)) {
  signal.throwIfAborted(); const work = parseScientificWorkV2(body, stage);
  const artifact = parseStageArtifactV2(proposed, work.experiment_id, work.configuration_hash, stage);
  if (typeof ports.acceptance?.validate !== 'function' || !/^sha256:[a-f0-9]{64}$/.test(ports.acceptance.validatorHash))
    throw new Error('trusted semantic validator required');
  await store.inspectWorkflow(work.experiment_id, work.configuration_hash, executionArn);
  const snapshot = await store.inspect(work.experiment_id);
  const active = () => { signal.throwIfAborted(); const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= snapshot.state.deadline || snapshot.state.cancelled
      || snapshot.registration.configurationHash !== work.configuration_hash)
      throw new Error('finalization campaign inactive'); };
  active(); const owners = snapshot.state.attempts.filter(a => a.stage === stage);
  if (owners.length !== (stage === 'execution' ? 2 : 1) || owners.some(a => !a.stopped || !a.taskArn)
    || new Set(owners.map(a => a.taskArn)).size !== owners.length)
    throw new Error('fixed-smoke finalization requires distinct attached stopped attempts');
  for (const owner of owners) {
    active(); const observation = await ports.observe(owner.taskArn!, signal);
    if (observation.taskArn !== owner.taskArn || observation.lastStatus !== 'STOPPED' || observation.exitCode !== 0)
      throw new Error('successful task stop not verified');
  }
  const fresh = await store.inspect(work.experiment_id); active();
  if (fresh.revision !== snapshot.revision || fresh.digest !== snapshot.digest || fresh.canonical !== snapshot.canonical)
    throw new Error('finalization snapshot changed');
  const acceptance: Acceptance = { validatorHash: ports.acceptance.validatorHash,
    async read(key, version) { active(); const bytes = await ports.acceptance.read(key, version); active(); return bytes; },
    async validate(manifest, files) { active(); await ports.acceptance.validate(manifest, files); active(); } };
  if (stage === 'execution') await store.acceptExecutionAggregate(body, artifact, acceptance);
  else await store.acceptStageResult(body, stage, owners[0].id, artifact, acceptance);
  signal.throwIfAborted();
  return sendScientificCallbackV2(store, body, stage, executionArn, ports, signal, clock);
}
