import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareValidatorStateCheckV2 } from '../lib/scientific-validator-state-v2.js';
import { scientificWorkKeyV2, type ScientificStageV2 } from '../lib/scientific-work-contract-v2.js';

function fixture() {
  const id = 'v2-state', hash = `sha256:${'a'.repeat(64)}`;
  const ref = (stage: ScientificStageV2) => ({ stage, experiment_id: id, configuration_hash: hash,
    key: scientificWorkKeyV2(id, hash, stage) + '/manifest.json', version_id: 'one', sha256: hash });
  const accepted = ref('generation');
  const snapshot: any = { registration: { campaignId: id, configurationHash: hash },
    state: { deadline: 20, cancelled: false }, revision: 1, digest: hash, canonical: 'snapshot' };
  const store: any = { inspect: async () => structuredClone(snapshot), completed: async () => ({ ...accepted }) };
  return { snapshot, accepted, run: () => prepareValidatorStateCheckV2(store, ref('evaluation'),
    [ref('generation')], new AbortController().signal, () => 10) };
}
test('live checker re-reads accepted references and revision', async () => {
  const f = fixture(); const check = await f.run(); await check.checkState(); assert.equal(check.revision, 1);
});
test('accepted version replacement blocks invocation result', async () => {
  const f = fixture(); const check = await f.run(); f.accepted.version_id = 'two';
  await assert.rejects(check.checkState(), /ancestry changed/);
});
test('revision drift or cancellation blocks invocation result', async () => {
  for (const change of ['revision', 'cancel']) {
    const f = fixture(); const check = await f.run();
    if (change === 'revision') f.snapshot.revision++; else f.snapshot.state.cancelled = true;
    await assert.rejects(check.checkState());
  }
});
