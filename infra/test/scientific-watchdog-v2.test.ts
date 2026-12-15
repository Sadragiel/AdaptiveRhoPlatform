import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileScientificTaskV2 } from '../lib/scientific-watchdog-v2.js';
import { watchdogTick } from '../lib/durable-execution.js';
const hash = `sha256:${'a'.repeat(64)}`, campaign = 'v2-test', attempt = 'worker-0';
function fixture() {
  const calls: string[] = [];
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const taskArn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${'a'.repeat(32)}`;
  const task: any = { taskArn, clusterArn: cluster, taskDefinitionArn: 'task-definition', lastStatus: 'RUNNING', createdAt: new Date(90000),
    tags: [{ key: 'ScientificCampaignId', value: campaign }, { key: 'ScientificAttemptId', value: attempt },
      { key: 'ScientificConfigurationHash', value: hash }] };
  const binding: any = { snapshot: { state: { cancelled: false, deadline: 200 },
    registration: { configurationHash: hash, envelope: { stages: { execution: { taskDeadlineSeconds: 60 } }, stopGraceSeconds: 10 } } },
    owner: { id: attempt, stage: 'execution', taskArn, stopped: false }, dispatch: { cluster, task_definition: 'task-definition', deadline: 150 } };
  let fail = '', first = 150;
  const store: any = { async watchdogBinding() { return binding; }, async cancel() { calls.push('cancel'); },
    async stopIntent() { calls.push('intent'); if (fail === 'intent') throw new Error('lost intent reply'); return first; },
    async releaseStopped() { calls.push('release'); } };
  const ecs: any = { async send(c: any) { calls.push(c.constructor.name);
    if (fail === 'read') throw new Error('read failed');
    if (c.constructor.name === 'DescribeTasksCommand') return { tasks: [task] };
    if (fail === 'stop') throw new Error('stop denied'); return {}; } };
  return { store, ecs, calls, task, binding, fail: (s: string) => { fail = s; }, first: (n: number) => { first = n; } };
}
test('active scientific task stays active without writes', async () => {
  const f = fixture(); assert.equal(await reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 100), 'ACTIVE');
  assert.deepEqual(f.calls, ['DescribeTasksCommand']);
});
test('deadline persists cancellation and intent before StopTask, never releases capacity', async () => {
  const f = fixture(); assert.equal(await reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 150), 'STOP_REQUESTED');
  assert.deepEqual(f.calls, ['DescribeTasksCommand', 'cancel', 'intent', 'StopTaskCommand']);
});
test('STOPPED confirmation alone permits release; already released is not repeated', async () => {
  const f = fixture(); f.task.lastStatus = 'STOPPED';
  assert.equal(await reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 100), 'STOPPED');
  assert.deepEqual(f.calls, ['DescribeTasksCommand', 'release']);
  f.calls.length = 0; f.binding.owner.stopped = true;
  await reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 100);
  assert.deepEqual(f.calls, ['DescribeTasksCommand']);
});
test('foreign tags and incomplete observation do not stop foreign tasks or release', async () => {
  for (const kind of ['foreign', 'duplicate', 'read']) {
    const f = fixture();
    if (kind === 'foreign') f.task.tags[0].value = 'v2-other';
    if (kind === 'duplicate') f.task.tags.push(f.task.tags[0]);
    if (kind === 'read') f.fail('read');
    await assert.rejects(reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 150));
    assert.deepEqual(f.calls, ['DescribeTasksCommand']);
  }
});
test('lost intent reply prevents stop; failed stop and elapsed grace cannot report completion', async () => {
  const f = fixture(); f.fail('intent');
  await assert.rejects(reconcileScientificTaskV2(f.ecs, f.store, campaign, attempt, 150), /intent/);
  assert.ok(!f.calls.includes('StopTaskCommand'));
  for (const kind of ['stop', 'grace']) {
    const g = fixture(); if (kind === 'stop') g.fail('stop'); else g.first(130);
    await assert.rejects(reconcileScientificTaskV2(g.ecs, g.store, campaign, attempt, 150));
    assert.ok(!g.calls.includes('release'));
  }
});
test('mixed inventory routes scientific tags before legacy accounting and withholds heartbeat on failure', async () => {
  const f = fixture(), effects: string[] = [];
  const ecs: any = { async send(c: any) { return c.constructor.name === 'ListTasksCommand'
    ? { taskArns: [f.task.taskArn] } : { tasks: [f.task] }; } };
  const ledger: any = { async activeAdmissions() { return []; }, async recordHeartbeat() { effects.push('heartbeat'); },
    async slot() { throw new Error('legacy slot must not be used'); } };
  const cluster = f.task.clusterArn;
  await watchdogTick(ecs, ledger, cluster, 100, undefined, async (arn, tags) => {
    assert.equal(arn, f.task.taskArn); assert.equal(tags.ScientificAttemptId, attempt); effects.push('scientific'); return 'ACTIVE';
  });
  assert.deepEqual(effects, ['scientific', 'heartbeat']);
  effects.length = 0;
  await assert.rejects(watchdogTick(ecs, ledger, cluster, 100), /failures/);
  assert.deepEqual(effects, []);
});
