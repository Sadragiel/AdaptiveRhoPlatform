import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { encodeExecutionEnvelopeV2, decodeExecutionEnvelopeV2 } from '../lib/scientific-execution-envelope-v2.js';
import { runScientificExecutionHostV2 } from '../lib/scientific-execution-host-v2.js';
const id = 'v2-host', hash = `sha256:${'a'.repeat(64)}`, revision = 'a'.repeat(40);
const arn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${'1'.repeat(32)}`;
const identity = { campaign: id, configurationHash: hash, attempt: 'worker-0', taskArn: arn };
function result() { const bytes = Buffer.from('{}'); return { result: bytes, lineage: {
  schema_version: '2.0.0', stage: 'execution', experiment_id: id, configuration_hash: hash,
  walk_configuration_hash: hash, settings_sha256: hash, held_out_sha256: hash, context_sha256: hash,
  policy_sha256: hash, result_sha256: contentHash(bytes), partition_index: 0, partition_count: 2 } as const }; }
function fixture() {
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id,
    configuration_hash: hash, callback_token_hash: hash, dependencies: scientificStagesV2.slice(0, 4).map(stage => ({
      stage, experiment_id: id, configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage)}/manifest.json`,
      version_id: 'v1', sha256: hash })) });
  const assignment = { ...identity, dispatchHash: hash, launchToken: 'launch', deadline: 200,
    bucket: 'adaptive-rho-dev-artifacts-000000000000-us-east-1' };
  const host: any = { image_digest: hash, code_revision: revision };
  const runtime: any = { imageDigest: hash, codeRevision: revision };
  const boundary = { campaign: id, configurationHash: hash, codeRevision: revision, assemblyHash: hash.slice(7) };
  const dispatch = { version: '14B.scientific-dispatch.2', cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    image_digest: hash, code_revision: revision, deadline: 200, settings: {
      key: `${scientificWorkKeyV2(id, hash, 'execution')}/settings/${hash.slice(7)}`, version_id: 'v1', bytes: 2, sha256: hash } };
  const calls: string[] = [], parent = new AbortController(); let bytes = Buffer.alloc(0), bad = false, lost = false;
  const store: any = { workerBody: async () => body, inspectLaunch: async () => ({ dispatch,
    dispatchDigest: hash, launchToken: 'launch', owner: { stage: 'execution' } }),
    inspect: async () => ({ state: { attempts: [{ id: 'worker-0', taskArn: arn, stage: 'execution', stopped: false }] } }),
    recordExecutionReport: async (_b: any, _a: any, task: string, ref: any) => {
      calls.push('record'); assert.equal(task, arn); assert.equal(ref.sha256, contentHash(bytes));
      if (lost) throw new Error('uncertain commit'); } };
  const s3: any = { config: { region: async () => 'us-east-1', maxAttempts: async () => 1 }, send: async (c: any) => {
    if (c.constructor.name === 'PutObjectCommand') {
      calls.push('put'); assert.equal(c.input.IfNoneMatch, '*'); assert.ok(c.input.Key.includes('/objects/'));
      bytes = Buffer.from(c.input.Body); return { VersionId: 'v1' };
    }
    calls.push('read'); const b = bad ? Buffer.from('bad') : bytes;
    return { VersionId: 'v1', ContentLength: b.length, Body: Readable.from([b]) };
  } };
  const bootstrap: any = async (_s: any, b: string, stage: any, attempt: any, _h: any, _r: any, signal: AbortSignal, execute: any) => {
    calls.push('bootstrap'); assert.equal(stage, 'execution'); assert.ok(!Object.hasOwn(JSON.parse(b), 'task_token'));
    return execute('local', signal, 'settings'); };
  const partition: any = () => async () => { calls.push('compute'); return result(); };
  const run = () => runScientificExecutionHostV2(store, s3, assignment, host, runtime, boundary, parent.signal, () => 100, bootstrap, partition);
  return { run, assignment, host, runtime, boundary, store, calls, parent, bad: () => { bad = true; }, lose: () => { lost = true; } };
}
test('execution envelope rejects foreign identity, invalid partition, extra fields and noncanonical base64', () => {
  const bytes = encodeExecutionEnvelopeV2(result(), identity);
  assert.deepEqual(decodeExecutionEnvelopeV2(bytes, identity).result, Buffer.from('{}'));
  for (const change of [(v: any) => { v.attempt = 'foreign'; }, (v: any) => { v.lineage.partition_index = 2; },
    (v: any) => { v.extra = true; }, (v: any) => { v.result_base64 += '\n'; },
    (v: any) => { v.lineage.result_sha256 = hash; }, (v: any) => { v.lineage.configuration_hash = 'bad'; }]) {
    const v = JSON.parse(bytes.toString()); change(v);
    assert.throws(() => decodeExecutionEnvelopeV2(Buffer.from(JSON.stringify(v)), identity));
  }
});
test('cloud host orders bootstrap, computation, immutable put/readback, durable report with no common manifest', async () => {
  const f = fixture(), ref = await f.run();
  assert.equal(ref.version_id, 'v1'); assert.deepEqual(f.calls, ['bootstrap', 'compute', 'put', 'read', 'record']);
});
test('runtime, boundary, launch and token mismatches refuse before computation or S3 writes', async () => {
  for (const kind of ['image', 'boundary', 'launch', 'deadline', 'token', 'abort']) {
    const f = fixture();
    if (kind === 'image') f.runtime.imageDigest = 'wrong';
    if (kind === 'boundary') f.boundary.campaign = 'v2-other';
    if (kind === 'launch') f.assignment.launchToken = 'wrong';
    if (kind === 'deadline') f.assignment.deadline = 100;
    if (kind === 'token') { const original = f.store.workerBody; f.store.workerBody = async () => {
      const v = JSON.parse(await original()); delete v.callback_token_hash; v.task_token = 'secret'; return JSON.stringify(v); }; }
    if (kind === 'abort') f.parent.abort();
    await assert.rejects(f.run()); assert.deepEqual(f.calls, []);
  }
});
test('corrupt readback prevents handoff, uncertain commit is never retried', async () => {
  const f = fixture(); f.bad(); await assert.rejects(f.run(), /readback/);
  assert.deepEqual(f.calls, ['bootstrap', 'compute', 'put', 'read']);
  const g = fixture(); g.lose(); await assert.rejects(g.run(), /uncertain/);
  assert.deepEqual(g.calls, ['bootstrap', 'compute', 'put', 'read', 'record']);
});
