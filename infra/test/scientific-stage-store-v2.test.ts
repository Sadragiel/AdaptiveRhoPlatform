import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { parseStageArtifactV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const hash = `sha256:${'a'.repeat(64)}`, id = 'v2-fixture';
const artifact = { stage: 'generation' as const, experiment_id: id, configuration_hash: hash,
  key: `${scientificWorkKeyV2(id, hash, 'generation')}/manifest.json`, version_id: 'v1', sha256: hash };
test('result reference canonicalization preserves identity independently of JSON key order', () => {
  const backwards = Object.fromEntries(Object.entries(artifact).reverse());
  assert.equal(JSON.stringify(parseStageArtifactV2(backwards, id, hash, 'generation')), JSON.stringify(artifact));
  assert.throws(() => parseStageArtifactV2({ ...artifact, version_id: 'null' }, id, hash, 'generation'));
  assert.throws(() => parseStageArtifactV2({ ...artifact, key: 'other' }, id, hash, 'generation'));
});
test('no single-worker execution completion or missing scientific validator can reach storage', async () => {
  let calls = 0;
  const store = new ScientificCampaignStoreV2({ async send() { calls++; throw new Error('unexpected I/O'); } } as any, 'local');
  await assert.rejects(store.acceptStageResult('', 'execution', 'a', artifact, {} as any), /aggregate/);
  await assert.rejects(store.acceptStageResult('', 'generation', 'a', artifact, {} as any), /validator/);
  await assert.rejects(store.reserveInputs('{}', 'training', 'a', async () => Buffer.alloc(0)), /envelope|fields/);
  assert.equal(calls, 0);
});
test('accepted-result inspection verifies record integrity and canonical reference', async () => {
  const canonical = JSON.stringify({ artifact, attempt: 'a', validatorHash: hash, inputDigest: hash });
  const row: any = { version: '14B.stage-result.2', canonical, digest: contentHash(Buffer.from(canonical)), artifact_canonical: JSON.stringify(artifact) };
  const store = new ScientificCampaignStoreV2({ async send(command: any) {
    assert.equal(command.input.ConsistentRead, true); return { Item: row };
  } } as any, 'local');
  assert.deepEqual(await store.completed(id, 'generation'), artifact);
  row.artifact_canonical = '{}';
  await assert.rejects(store.completed(id, 'generation'), /binding corrupt/);
  row.canonical += ' ';
  await assert.rejects(store.completed(id, 'generation'), /corrupt/);
});
