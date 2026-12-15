import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { ScientificInputS3V2 } from '../lib/scientific-input-s3-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { awaitScientificAttachmentV2 } from '../lib/scientific-await-attachment-v2.js';
import { runScientificPythonHostV2 } from '../lib/scientific-python-host-v2.js';
const data = Buffer.from('{}'), hash = contentHash(data), config = 'sha256:' + 'a'.repeat(64), id = 'v2-reader';
const prefix = (s: any) => scientificWorkKeyV2(id, config, s);
function fixture() {
  const body = JSON.stringify({ schema_version: '2.0.0', experiment_id: id, configuration_hash: config,
    task_class: 'evaluation', callback_token_hash: hash,
    dependencies: [{ stage: 'generation', experiment_id: id, configuration_hash: config,
      key: prefix('generation') + '/manifest.json', version_id: 'v1', sha256: hash }] });
  const dispatch: any = { version: '14B.scientific-dispatch.2', cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-evaluation:1', image_digest: hash,
    code_revision: 'a'.repeat(40), deadline: 200, settings: { key: prefix('evaluation') + '/settings/' + hash.slice(7),
      version_id: 'v1', sha256: hash, bytes: 2 } };
  const calls: any[] = [], parent = new AbortController();
  let response: any = () => ({ VersionId: 'v1', ContentLength: 2, Body: Readable.from([data]) });
  const client: any = { config: { region: async () => 'us-east-1', maxAttempts: async () => 1 },
    send: async (c: any) => { calls.push(c.input); return response(); } };
  const reader = new ScientificInputS3V2(client, 'adaptive-rho-dev-artifacts-000000000000-us-east-1', body, 'evaluation', dispatch, parent.signal);
  return { reader, calls, client, parent, body, dispatch, settings: dispatch.settings.key, response: (r: any) => { response = r; } };
}
test('Python host binds launch and composes scoped reads, without handing off a token', async () => {
  const f = fixture(); let runs = 0;
  const assignment: any = { campaign: id, attempt: 'a', stage: 'evaluation', configurationHash: config,
    dispatchHash: hash, launchToken: 'launch', deadline: 200, bucket: 'adaptive-rho-dev-artifacts-000000000000-us-east-1' };
  const store: any = { workerBody: async () => f.body, inspectLaunch: async () => ({ dispatch: f.dispatch,
    dispatchDigest: hash, launchToken: 'launch', owner: { stage: 'evaluation' } }) };
  const host: any = { image_digest: hash, code_revision: 'a'.repeat(40) };
  const run: any = async (_s: any, body: string, _stage: any, _attempt: any, _h: any, _r: any, objects: any) => {
    runs++; assert.ok(!Object.hasOwn(JSON.parse(body), 'task_token'));
    assert.deepEqual(await objects.read(f.settings, 'v1'), data);
    await assert.rejects(objects.read(prefix('training') + '/manifest.json', 'v1'));
    return 'published';
  };
  assert.equal(await runScientificPythonHostV2(store, f.client, assignment, host, {} as any, f.parent.signal, () => 100, run), 'published');
  await assert.rejects(runScientificPythonHostV2(store, f.client, { ...assignment, dispatchHash: config }, host, {} as any, f.parent.signal, () => 100, run));
  await assert.rejects(runScientificPythonHostV2(store, f.client, { ...assignment, stage: 'execution' }, host, {} as any, f.parent.signal, () => 100, run));
  const tokenBody = JSON.parse(f.body); delete tokenBody.callback_token_hash; tokenBody.task_token = 'controller-secret';
  store.workerBody = async () => JSON.stringify(tokenBody);
  await assert.rejects(runScientificPythonHostV2(store, f.client, assignment, host, {} as any, f.parent.signal, () => 100, run));
  assert.equal(runs, 1);
});
test('input reader pins settings and ancestors to versions and verifies bytes', async () => {
  const f = fixture();
  for (const key of [f.settings, prefix('generation') + '/manifest.json', prefix('generation') + '/objects/' + hash.slice(7)])
    assert.deepEqual(await f.reader.read(key, 'v1'), data);
  assert.ok(f.calls.every(c => c.VersionId === 'v1'));
});
test('reader rejects other stages, settings versions, traversal, latest and cancelled requests before I/O', async () => {
  const f = fixture();
  for (const [key, version] of [[f.settings, 'v2'], [f.settings, 'null'], [prefix('training') + '/manifest.json', 'v1'],
    [prefix('generation') + '/objects/../manifest.json', 'v1'], [prefix('generation') + '/manifest.json', 'v2']])
    await assert.rejects(f.reader.read(key, version));
  f.parent.abort(); await assert.rejects(f.reader.read(f.settings, 'v1')); assert.equal(f.calls.length, 0);
});
test('reader rejects wrong returned version, oversized/truncated stream, corruption and unsafe client', async () => {
  const f = fixture();
  for (const response of [() => ({ VersionId: 'v2', Body: Readable.from([data]) }),
    () => ({ VersionId: 'v1', ContentLength: 262145, Body: Readable.from([]) }),
    () => ({ VersionId: 'v1', ContentLength: 3, Body: Readable.from([data]) }),
    () => ({ VersionId: 'v1', Body: Readable.from([Buffer.from('[]')]) }),
    () => ({ VersionId: 'v1', Body: Readable.from([Buffer.alloc(262145)]) })]) {
    f.response(response); await assert.rejects(f.reader.read(f.settings, 'v1'));
  }
  const count = f.calls.length; f.client.config.maxAttempts = async () => 3;
  await assert.rejects(f.reader.read(f.settings, 'v1')); assert.equal(f.calls.length, count);
});
test('attachment startup wait observes coordinator attachment without writing', async () => {
  let calls = 0, waits = 0;
  const store: any = { inspect: async () => ({ registration: { configurationHash: config }, state: { deadline: 200,
    cancelled: false, attempts: [{ id: 'a', stage: 'evaluation', stopped: false, taskArn: ++calls === 3 ? 'task' : null }] } }) };
  await awaitScientificAttachmentV2(store, id, 'evaluation', 'a', 'task', config, 190,
    new AbortController().signal, () => 100, async () => { waits++; });
  assert.equal(calls, 3); assert.equal(waits, 2);
});
test('attachment wait is bounded, fails closed on mismatch/cancellation and never swallows store failure', async () => {
  for (const mode of ['pending', 'other', 'cancelled', 'error']) {
    let calls = 0;
    const store: any = { inspect: async () => {
      calls++; if (mode === 'error') throw new Error('read failure');
      return { registration: { configurationHash: config }, state: { deadline: 200, cancelled: mode === 'cancelled',
        attempts: [{ id: 'a', stage: 'evaluation', stopped: false, taskArn: mode === 'other' ? 'other-task' : null }] } };
    } };
    await assert.rejects(awaitScientificAttachmentV2(store, id, 'evaluation', 'a', 'task', config, 190,
      new AbortController().signal, () => 100, async () => {}));
    assert.equal(calls, mode === 'pending' ? 30 : 1);
  }
});
