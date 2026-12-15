import assert from 'node:assert/strict';
import test from 'node:test';
import { epochWorkerConfiguration, completeEpochWorker, runEpochWorkerMain } from '../lib/epoch-worker-main.js';

function fixture() {
  const env = { ADAPTIVE_RHO_ROOT_ADMISSION_ID: 'root', ADAPTIVE_RHO_LAUNCH_TOKEN: '11111111-1111-4111-8111-111111111111',
    ADAPTIVE_RHO_DISPATCH_HASH: 'sha256:' + 'a'.repeat(64), ADAPTIVE_RHO_IMAGE_DIGEST: 'sha256:' + 'b'.repeat(64),
    ARTIFACT_BUCKET: 'adaptive-rho-dev-artifacts-000000000000-us-east-1',
    ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/local-fixture', ADAPTIVE_RHO_DEADLINE: '1100' };
  const manifest: any = { epoch_worker_version: '14B.epoch-worker.1', code_revision: 'c'.repeat(40), worker_dll_sha256: 'sha256:' + 'd'.repeat(64) };
  return { env, manifest };
}
test('epoch mode requires image manifest opt-in and bounded validated configuration', () => {
  const f = fixture(); assert.equal(epochWorkerConfiguration(f.env, f.manifest, 1000).root, 'root');
  for (const patch of [{ epoch_worker_version: undefined }, { interruption_test: {} }, { worker_dll_sha256: 'bad' }])
    assert.throws(() => epochWorkerConfiguration(f.env, { ...f.manifest, ...patch }, 1000));
  for (const patch of [{ ADAPTIVE_RHO_DEADLINE: '1000' }, { ADAPTIVE_RHO_DEADLINE: '1700' },
    { ARTIFACT_BUCKET: 'foreign' }, { ECS_CONTAINER_METADATA_URI_V4: 'http://example.com' }, { ADAPTIVE_RHO_LAUNCH_TOKEN: 'bad' }])
    assert.throws(() => epochWorkerConfiguration({ ...f.env, ...patch }, f.manifest, 1000));
});
test('default image and pre-aborted invocation refuse before SDK creation', async () => {
  await assert.rejects(runEpochWorkerMain({}, {}, new AbortController().signal), /configuration/);
  const f = fixture(); f.env.ADAPTIVE_RHO_DEADLINE = String(Math.floor(Date.now() / 1000) + 30);
  await assert.rejects(runEpochWorkerMain(f.env, f.manifest, AbortSignal.abort()));
});
function pipeline() {
  const f = fixture(), c = epochWorkerConfiguration(f.env, f.manifest, 1000), events: string[] = [];
  const request = { deadline: c.deadline, image_digest: c.image, cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution' };
  const store: any = { inspectDispatch: async () => ({ canonical: JSON.stringify(request), sha256: c.hash }) };
  const inputs: any = { load: async () => { events.push('input'); return { bytes: Buffer.from('input') }; } };
  const publisher: any = { publish: async () => { events.push('publish'); }, reconcile: async () => { events.push('reconcile'); return 'verified'; } };
  const bootstrap: any = async () => { events.push('bootstrap'); return Buffer.from('output'); };
  return { events, publisher, request, run: (signal = new AbortController().signal) =>
    completeEpochWorker(c, {} as any, store, inputs, publisher, signal, () => 1000, bootstrap) };
}
test('successful entry completes only after publication and reconciliation', async () => {
  const f = pipeline(); assert.equal(await f.run(), 'verified');
  assert.deepEqual(f.events, ['bootstrap', 'input', 'publish', 'reconcile']);
});
test('dispatch mismatch refuses execution and uncertain publication never retries', async () => {
  const f = pipeline(); f.request.deadline++; await assert.rejects(f.run(), /differs/); assert.deepEqual(f.events, []);
  const g = pipeline(); g.publisher.publish = async () => { g.events.push('publish'); throw new Error('lost write reply'); };
  await assert.rejects(g.run(), /lost write/); assert.deepEqual(g.events, ['bootstrap', 'input', 'publish']);
});
test('abort and failed reconciliation cannot report completion', async () => {
  const f = pipeline(); await assert.rejects(f.run(AbortSignal.abort())); assert.deepEqual(f.events, []);
  const g = pipeline(); g.publisher.reconcile = async () => { throw new Error('corrupt stored result'); };
  await assert.rejects(g.run(), /corrupt/);
});
