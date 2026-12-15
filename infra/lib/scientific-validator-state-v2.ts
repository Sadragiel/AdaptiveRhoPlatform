import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseStageArtifactV2, scientificStagesV2, type StageArtifactV2 } from './scientific-work-contract-v2.js';

/** Controller-side live state fence around remote validation. Uses the real
 * store's strongly consistent inspect/completed reads when composed in AWS.
 * This is NOT a transaction or lease: acceptStageResult/acceptExecutionAggregate
 * must still condition their durable write on the snapshot and accepted inputs.
 * No DynamoDB rights need to be delegated to the Python validator. */
export async function prepareValidatorStateCheckV2(
  store: Pick<ScientificCampaignStoreV2, 'inspect' | 'completed'>,
  proposed: StageArtifactV2, ancestors: readonly StageArtifactV2[], signal: AbortSignal,
  clock = () => Math.floor(Date.now() / 1000)) {
  proposed = parseStageArtifactV2(proposed, proposed.experiment_id, proposed.configuration_hash, proposed.stage);
  const stages = scientificStagesV2.slice(0, scientificStagesV2.indexOf(proposed.stage));
  if (ancestors.length !== stages.length) throw new Error('incomplete validator ancestry');
  const refs = ancestors.map((ref, i) => parseStageArtifactV2(ref, proposed.experiment_id, proposed.configuration_hash, stages[i]));
  const active = (s: Awaited<ReturnType<typeof store.inspect>>) => {
    signal.throwIfAborted(); const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= s.state.deadline || s.state.cancelled
      || s.registration.campaignId !== proposed.experiment_id || s.registration.configurationHash !== proposed.configuration_hash)
      throw new Error('validator campaign inactive');
  };
  signal.throwIfAborted(); const snapshot = await store.inspect(proposed.experiment_id); active(snapshot);
  const checkState = async () => {
    active(snapshot);
    for (const ref of refs) {
      const raw = await store.completed(proposed.experiment_id, ref.stage); active(snapshot);
      const actual = parseStageArtifactV2(raw, proposed.experiment_id, proposed.configuration_hash, ref.stage);
      if (actual.key !== ref.key || actual.version_id !== ref.version_id || actual.sha256 !== ref.sha256)
        throw new Error('validator accepted ancestry changed');
    }
    const fresh = await store.inspect(proposed.experiment_id); active(fresh);
    if (fresh.revision !== snapshot.revision || fresh.digest !== snapshot.digest || fresh.canonical !== snapshot.canonical)
      throw new Error('validator campaign snapshot changed');
  };
  await checkState();
  return { checkState, revision: snapshot.revision, digest: snapshot.digest,
    allowPilotInventory: snapshot.registration.envelope?.pilotTiming?.version === '14B.pilot-timing.3' };
}
