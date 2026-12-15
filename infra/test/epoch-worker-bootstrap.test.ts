import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverEpochTask, readTaskMetadata, bootstrapEpochWorker } from '../lib/epoch-worker-bootstrap.js';

const uri = 'http://169.254.170.2/v4/synthetic-container';
function setup() {
  const d = { cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    image_digest: 'sha256:' + 'b'.repeat(64) };
  const container = { Name: 'worker', DockerId: 'synthetic-container', Type: 'NORMAL', ImageID: d.image_digest,
    KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
  const task = { Cluster: d.cluster, TaskARN: d.cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32),
    Family: 'adaptive-rho-dev-worker', Revision: '1', LaunchType: 'FARGATE',
    KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] };
  const calls: string[] = [];
  const read = async (url: string) => { calls.push(url); return url === uri ? container : task; };
  return { d, container, task, calls, read };
}
test('metadata resolves current worker identity with ARN or short cluster name', async () => {
  const f = setup();
  for (const cluster of [f.d.cluster, 'adaptive-rho-dev-execution']) {
    f.task.Cluster = cluster;
    assert.equal(await discoverEpochTask(uri, f.d, new AbortController().signal, f.read), f.task.TaskARN);
  }
  assert.deepEqual(f.calls, [uri, uri + '/task', uri, uri + '/task']);
});
test('metadata refuses foreign endpoints and expectations before network', async () => {
  const f = setup();
  for (const url of ['https://example.com', uri + '?x=1', uri + '/task', uri + '\n',
    'http://169.254.169.254/v4/test', 'http://user@169.254.170.2/v4/test']) {
    await assert.rejects(discoverEpochTask(url, f.d, new AbortController().signal, f.read));
  }
  await assert.rejects(discoverEpochTask(uri, { ...f.d, task_definition: f.d.task_definition.replace('000000000000', '111111111111') },
    new AbortController().signal, f.read));
  assert.deepEqual(f.calls, []);
});
test('metadata rejects mismatched task, image, container, definition, status and allocation', async () => {
  const mutations: ((f: ReturnType<typeof setup>) => void)[] = [
    f => { f.task.TaskARN += '/foreign'; }, f => { f.task.Cluster = 'foreign'; },
    f => { f.task.Revision = '2'; }, f => { f.task.Family = 'foreign'; },
    f => { f.container.ImageID = 'sha256:' + 'c'.repeat(64); },
    f => { f.task.Containers = [{ ...f.container, DockerId: 'other' }]; },
    f => { f.task.Containers.push(f.container); }, f => { f.container.Name = 'sidecar'; },
    f => { f.task.KnownStatus = 'STOPPED'; }, f => { f.container.DesiredStatus = 'STOPPED'; },
    f => { f.task.LaunchType = 'EC2'; }, f => { f.task.Limits.CPU = 2; },
    f => { f.task.Limits.Memory = 4096; }
  ];
  for (const mutate of mutations) {
    const f = setup(); mutate(f);
    await assert.rejects(discoverEpochTask(uri, f.d, new AbortController().signal, f.read), /differs/);
  }
});
test('abort and metadata read failure never return identity or retry', async () => {
  const f = setup();
  await assert.rejects(discoverEpochTask(uri, f.d, AbortSignal.abort(), f.read));
  assert.equal(f.calls.length, 0);
  let reads = 0;
  await assert.rejects(discoverEpochTask(uri, f.d, new AbortController().signal, async () => { reads++; throw new Error('unavailable'); }));
  assert.equal(reads, 1);
  await assert.rejects(readTaskMetadata(uri, AbortSignal.abort()));
  await assert.rejects(readTaskMetadata('http://example.com', new AbortController().signal));
});
test('bootstrap metadata failure makes no worker claim or execution', async () => {
  const f = setup(); let reads = 0;
  const store = { inspectDispatch: async () => { reads++; return { canonical: JSON.stringify(f.d) }; } };
  f.task.Revision = '2';
  await assert.rejects(bootstrapEpochWorker(store as any, {} as any, 'root', 'token',
    { imageDigest: f.d.image_digest } as any, uri, new AbortController().signal, () => 1000, f.read), /differs/);
  assert.equal(reads, 1);
});
