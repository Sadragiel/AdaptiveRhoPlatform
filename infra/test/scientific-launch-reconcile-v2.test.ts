import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoverScientificAttachmentV2 } from '../lib/scientific-launch-reconcile-v2.js';
import { mixedScientificWatchdogTickV2 } from '../lib/scientific-watchdog-v2.js';
const hash = `sha256:${'a'.repeat(64)}`, campaign = 'v2-recovery', attempt = 'attempt-0';
function fixture() {
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const arn = cluster.replace(':cluster/', ':task/') + '/' + 'f'.repeat(32);
  const b: any = { owner: { taskArn: null }, snapshot: { registration: { configurationHash: hash }, state: { cancelled: true } },
    dispatch: { cluster, task_definition: 'definition:1' }, dispatchDigest: hash, launchToken: 'local-launch-token' };
  const task: any = { taskArn: arn, clusterArn: cluster, taskDefinitionArn: 'definition:1', startedBy: b.launchToken,
    tags: [{ key: 'ScientificCampaignId', value: campaign }, { key: 'ScientificAttemptId', value: attempt },
      { key: 'ScientificConfigurationHash', value: hash }, { key: 'ScientificDispatchHash', value: hash }] };
  const calls: string[] = [];
  const store: any = { async inspectLaunch() { calls.push('inspect'); return b; },
    async attach(c: string, a: string, t: string) { assert.equal(c, campaign); assert.equal(a, attempt); assert.equal(t, arn); calls.push('attach'); } };
  const ecs: any = { async send(cmd: any) { assert.equal(cmd.constructor.name, 'DescribeTasksCommand'); calls.push('describe'); return { tasks: [task] }; } };
  return { b, task, calls, store, ecs, arn, run: () => recoverScientificAttachmentV2(ecs, store, campaign, attempt, arn) };
}
test('cancelled campaign can recover actual attachment without launch, stop or release', async () => {
  const f = fixture(); assert.deepEqual(await f.run(), { attached: true });
  assert.deepEqual(f.calls, ['inspect', 'describe', 'attach']);
});
test('foreign task, launch identity, dispatch or duplicate tags cannot attach', async () => {
  for (const kind of ['owner', 'token', 'definition', 'tag', 'duplicate']) {
    const f = fixture();
    if (kind === 'owner') f.b.owner.taskArn = 'other';
    if (kind === 'token') f.task.startedBy = 'other';
    if (kind === 'definition') f.task.taskDefinitionArn = 'definition:2';
    if (kind === 'tag') f.task.tags[3].value = 'other';
    if (kind === 'duplicate') f.task.tags.push(f.task.tags[0]);
    await assert.rejects(f.run()); assert.ok(!f.calls.includes('attach'));
  }
});
test('lost attachment response is surfaced without resend or capacity release', async () => {
  const f = fixture(); let count = 0;
  f.store.attach = async () => { count++; throw new Error('lost committed reply'); };
  await assert.rejects(f.run(), /lost committed/); assert.equal(count, 1);
});
test('mixed watchdog recovers STOPPED attachment before releasing and recording health', async () => {
  const f = fixture(); f.task.lastStatus = 'STOPPED';
  f.b.owner.stopped = false;
  f.store.dispatchBinding = async () => f.b;
  f.store.watchdogBinding = async () => { assert.equal(f.b.owner.taskArn, f.arn); return f.b; };
  f.store.attach = async () => { f.calls.push('attach'); f.b.owner.taskArn = f.arn; };
  f.store.releaseStopped = async () => { f.calls.push('release'); };
  f.ecs.send = async (cmd: any) => cmd.constructor.name === 'ListTasksCommand'
    ? { taskArns: [f.arn] } : { tasks: [f.task] };
  const ledger: any = { async activeAdmissions() { return []; }, async recordHeartbeat() { f.calls.push('heartbeat'); } };
  await mixedScientificWatchdogTickV2(f.ecs, ledger, {} as any, f.store, f.b.dispatch.cluster, 100);
  assert.deepEqual(f.calls, ['inspect', 'attach', 'release', 'heartbeat']);
});
