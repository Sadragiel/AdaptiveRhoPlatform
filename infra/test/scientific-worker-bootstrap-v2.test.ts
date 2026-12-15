import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootstrapScientificWorkerV2 } from '../lib/scientific-worker-bootstrap-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';

async function fixture() {
  const id = 'v2-bootstrap', image = `sha256:${'a'.repeat(64)}`, hash = `sha256:${'b'.repeat(64)}`;
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const taskArn = cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32);
  const host = { cluster, task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    image_digest: image, code_revision: 'a'.repeat(40), deadline: 105, workspaceBase: await mkdtemp(join(tmpdir(), 'rho-bootstrap-')),
    metadataUri: 'http://169.254.170.2/v4/synthetic' };
  const container = { Name: 'worker', DockerId: 'synthetic', Type: 'NORMAL', ImageID: image, KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
  const task = { Cluster: cluster, TaskARN: taskArn, Family: 'adaptive-rho-dev-worker', Revision: '1', LaunchType: 'FARGATE',
    KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] };
  const snapshot: any = { registration: { campaignId: id, configurationHash: hash,
    envelope: { stages: { generation: { imageDigest: image, taskDeadlineSeconds: 10 } } } },
    state: { deadline: 110, cancelled: false, attempts: [{ id: 'a', stage: 'generation', taskArn, stopped: false }] },
    revision: 1, digest: 'fixed', canonical: 'fixed' };
  let claimed = false;
  const settings = { key: `${scientificWorkKeyV2(id, hash, 'generation')}/settings/${contentHash(Buffer.from('{}')).slice(7)}`,
    version_id: 'v1', sha256: contentHash(Buffer.from('{}')), bytes: 2 };
  const store: any = { inspect: async () => structuredClone(snapshot), completed: async () => { throw new Error('no ancestors'); },
    inspectDispatch: async () => ({ digest: 'fixed', dispatch: { version: '14B.scientific-dispatch.2', cluster,
      task_definition: host.task_definition, image_digest: image, code_revision: host.code_revision, deadline: 105, settings } }),
    claimWorker: async () => { if (claimed) throw new Error('duplicate claim'); claimed = true; },
    inspectWorkerClaim: async () => { assert.ok(claimed); return { digest: hash }; } };
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: id,
    configuration_hash: hash, dependencies: [], task_token: 'synthetic' });
  const parent = new AbortController();
  const run = (execute: (workspace: string, signal: AbortSignal) => Promise<unknown>) => bootstrapScientificWorkerV2(
    store, body, 'generation', 'a', host, async () => Buffer.from('{}'), parent.signal, execute,
    () => 100, async url => url === host.metadataUri ? container : task);
  return { host, container, snapshot, store, run, parent };
}
test('bootstrap composes discovery, input readiness, claim and monitored execution once', async () => {
  const f = await fixture(); let count = 0;
  const execute = async (workspace: string) => { count++; await access(join(workspace, 'inputs-ready.json')); return 42; };
  assert.equal(await f.run(execute), 42);
  await assert.rejects(f.run(execute), /duplicate claim/); assert.equal(count, 1);
});
test('wrong metadata image or unattached identity never claims or executes', async () => {
  for (const mutate of [(f: any) => { f.container.ImageID = 'wrong'; }, (f: any) => { f.snapshot.state.attempts[0].taskArn = 'other'; }]) {
    const f = await fixture(); mutate(f); let calls = 0;
    f.store.claimWorker = async () => { calls++; };
    await assert.rejects(f.run(async () => { calls++; })); assert.equal(calls, 0);
  }
});
test('lost claim response or cancellation after claim cannot execute', async () => {
  for (const lost of [true, false]) {
    const f = await fixture(); let calls = 0;
    const original = f.store.claimWorker;
    f.store.claimWorker = async () => { await original(); if (lost) throw new Error('lost response'); f.parent.abort(); };
    await assert.rejects(f.run(async () => { calls++; })); assert.equal(calls, 0);
  }
});
test('missing dispatch or mismatched runtime cannot claim or execute', async () => {
  for (const missing of [true, false]) {
    const f = await fixture(); let calls = 0;
    if (missing) f.store.inspectDispatch = async () => { throw new Error('absent dispatch'); };
    else f.host.image_digest = 'sha256:' + 'f'.repeat(64);
    f.store.claimWorker = async () => { calls++; };
    await assert.rejects(f.run(async () => { calls++; })); assert.equal(calls, 0);
  }
});
