import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificStagesV2, scientificWorkKeyV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';

const id = 'v2-aggregate', hash = `sha256:${'a'.repeat(64)}`;
function fixture(count = 2) {
  const writes: any[] = [], objects = new Map<string, Uint8Array>(), refs: StageArtifactV2[] = [];
  const attempts = Array.from({ length: count }, (_, n) => ({ id: `worker-${n}`, stage: 'execution',
    taskArn: `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${String(n).padStart(32, '0')}`, stopped: true }));
  let uncertain = false, missingClaim = false;
  const client = { config: { maxAttempts: async () => 1 }, async send(c: any) {
    if (c.constructor.name === 'GetCommand') {
      return { Item: { version: '14B.stage-input.2', canonical: inputCanonical, digest: contentHash(Buffer.from(inputCanonical)) } };
    }
    writes.push(c.input.TransactItems);
    if (uncertain) throw new Error('conditional/uncertain write');
    return {};
  } } as any;
  const store = new ScientificCampaignStoreV2(client, 'local', () => 100);
  const snapshot: any = { revision: 7, digest: hash, canonical: 'fixed',
    registration: { campaignId: id, configurationHash: hash, envelope: { stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: hash }])) } },
    state: { cancelled: false, deadline: 1000, attempts } };
  store.inspect = async () => snapshot;
  store.completed = async (_id, stage) => refs.find(r => r.stage === stage)!;
  store.inspectWorkerClaim = async () => { if (missingClaim) throw new Error('claim absent'); return { digest: hash }; };
  function output(stage: typeof scientificStagesV2[number], extra: Record<string, Uint8Array> = {}) {
    const prefix = scientificWorkKeyV2(id, hash, stage);
    const files = Object.entries({ 'manifest.json': Buffer.from('{}'), ...extra }).map(([path, bytes]) => {
      const sha256 = contentHash(bytes), key = `${prefix}/objects/${sha256.slice(7)}`;
      objects.set(key, bytes); return { path, key, version_id: 'v1', bytes: bytes.length, sha256 };
    });
    const bytes = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage, experiment_id: id,
      configuration_hash: hash, image_digest: hash, dependencies: [...refs], files }));
    const key = `${prefix}/manifest.json`; objects.set(key, bytes);
    return { stage, experiment_id: id, configuration_hash: hash, key, version_id: 'v1', sha256: contentHash(bytes) };
  }
  for (const stage of scientificStagesV2.slice(0, 4)) refs.push(output(stage, stage === 'training' ? {
    'accepted-model.onnx': Buffer.from('model'), 'dataset-metadata.json': Buffer.from('{}'), 'v2-training-lineage.json': Buffer.from('{}') } : {}));
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id,
    configuration_hash: hash, dependencies: refs, task_token: 'local' });
  const inputCanonical = JSON.stringify({ version: '14B.stage-input.2', campaignId: id, stage: 'execution',
    configurationHash: hash, dependencies: refs, callbackTokenHash: contentHash(Buffer.from('local')) });
  const members = attempts.map(a => ({ attempt: a.id, taskArn: a.taskArn,
    inputDigest: contentHash(Buffer.from(inputCanonical)), claimDigest: hash }));
  const receipt = (m = members) => Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage: 'execution',
    experiment_id: id, configuration_hash: hash, members: m }));
  const artifact = output('execution', { 'execution-attempts.json': receipt() });
  const ports = { read: async (key: string) => objects.get(key)!, validatorHash: hash, validate: async () => {} };
  return { store, body, artifact, ports, writes, attempts, snapshot, output, receipt, members,
    missing: () => { missingClaim = true; }, uncertain: () => { uncertain = true; } };
}

test('aggregate fences every claim/input, campaign revision, ancestors and insert-only result', async () => {
  const f = fixture(); await f.store.acceptExecutionAggregate(f.body, f.artifact, f.ports);
  assert.equal(f.writes.length, 1);
  const tx = f.writes[0];
  assert.equal(tx.filter((x: any) => x.ConditionCheck?.Key.pk.startsWith('SCIENTIFIC_WORKER_CLAIM#')).length, 2);
  assert.equal(tx.filter((x: any) => x.ConditionCheck?.Key.sk.startsWith('INPUT_BINDING#')).length, 2);
  assert.equal(tx.filter((x: any) => x.ConditionCheck?.Key.sk.startsWith('STAGE_RESULT#')).length, 4);
  assert.ok(tx.some((x: any) => x.ConditionCheck?.ExpressionAttributeValues?.[':revision'] === 7));
  const put = tx.find((x: any) => x.Put).Put;
  assert.equal(put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.deepEqual(JSON.parse(put.Item.canonical).members, f.members);
  assert.equal(f.attempts.length, 2); // no release/refund/reset in acceptance
});

test('empty, running, unattached or unclaimed worker prevents aggregate acceptance', async () => {
  for (const kind of ['empty', 'running', 'unattached', 'unclaimed']) {
    const f = fixture(kind === 'empty' ? 0 : 2);
    if (kind === 'running') f.attempts[1].stopped = false;
    if (kind === 'unattached') f.attempts[1].taskArn = null as any;
    if (kind === 'unclaimed') f.missing();
    await assert.rejects(f.store.acceptExecutionAggregate(f.body, f.artifact, f.ports), /stopped|claim/);
    assert.equal(f.writes.length, 0);
  }
});

test('omitted, duplicate and foreign aggregate members cannot be accepted', async () => {
  for (const kind of ['omit', 'duplicate', 'foreign', 'missing']) {
    const f = fixture(), m = [...f.members];
    if (kind === 'omit') m.pop();
    if (kind === 'duplicate') m[1] = m[0];
    if (kind === 'foreign') m[1] = { ...m[1], taskArn: 'foreign' };
    const artifact = f.output('execution', kind === 'missing' ? {} : { 'execution-attempts.json': f.receipt(m) });
    await assert.rejects(f.store.acceptExecutionAggregate(f.body, artifact, f.ports), /membership/);
    assert.equal(f.writes.length, 0);
  }
});

test('semantic rejection and cancellation prevent write; uncertain commit is not retried', async () => {
  const f = fixture();
  await assert.rejects(f.store.acceptExecutionAggregate(f.body, f.artifact,
    { ...f.ports, validate: async () => { throw new Error('invalid equation'); } }), /equation/);
  assert.equal(f.writes.length, 0);
  f.snapshot.state.cancelled = true;
  await assert.rejects(f.store.acceptExecutionAggregate(f.body, f.artifact, f.ports), /inactive/);
  assert.equal(f.writes.length, 0);
  f.snapshot.state.cancelled = false; f.uncertain();
  await assert.rejects(f.store.acceptExecutionAggregate(f.body, f.artifact, f.ports), /uncertain/);
  assert.equal(f.writes.length, 1);
});
