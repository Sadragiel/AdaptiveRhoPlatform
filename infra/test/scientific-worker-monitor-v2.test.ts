import test from 'node:test';
import assert from 'node:assert/strict';
import { withScientificWorkerMonitorV2 } from '../lib/scientific-worker-monitor-v2.js';
import { runBoundedProcess } from '../lib/scientific-worker.js';

function fixture() {
  const id = 'v2-monitor', hash = `sha256:${'a'.repeat(64)}`, arn = 'synthetic-task';
  const state: any = { registration: { campaignId: id, configurationHash: hash,
    envelope: { stages: { generation: { taskDeadlineSeconds: 10 } } } },
    state: { deadline: 120, cancelled: false, attempts: [{ id: 'a', stage: 'generation', taskArn: arn, stopped: false }] },
    revision: 1, digest: 'fixed', canonical: 'fixed' };
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: id,
    configuration_hash: hash, dependencies: [], task_token: 'synthetic-token' });
  const store = { async inspect() { return structuredClone(state); }, async inspectWorkerClaim() { return { digest: hash }; } };
  const run = <T>(execute: (s: AbortSignal) => Promise<T>, deadline = 105) => withScientificWorkerMonitorV2(
    store, body, 'generation', 'a', arn, deadline, new AbortController().signal, execute, () => 100);
  return { state, store, run };
}
test('scientific monitor checks claim/state before process and after result', async () => {
  const f = fixture(); let claims = 0;
  f.store.inspectWorkerClaim = async () => { claims++; return { digest: 'fixed' }; };
  assert.equal(await f.run(async () => 42), 42); assert.equal(claims, 2);
  await assert.rejects(f.run(async () => { f.state.state.cancelled = true; return 42; }), /active/);
});
test('missing claim, wrong task, cancelled campaign and expanded deadline never execute', async () => {
  for (const kind of ['claim', 'task', 'cancel', 'deadline']) {
    const f = fixture(); let calls = 0;
    if (kind === 'claim') f.store.inspectWorkerClaim = async () => { throw new Error('missing claim'); };
    if (kind === 'task') f.state.state.attempts[0].taskArn = 'other';
    if (kind === 'cancel') f.state.state.cancelled = true;
    await assert.rejects(f.run(async () => { calls++; }, kind === 'deadline' ? 111 : 105));
    assert.equal(calls, 0);
  }
});
test('campaign cancellation aborts an actual bounded child process', async () => {
  const f = fixture(), started = Date.now();
  await assert.rejects(f.run(signal => {
    const timer = setTimeout(() => { f.state.state.cancelled = true; }, 100);
    return runBoundedProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'],
      cwd: process.cwd(), timeoutMilliseconds: 10000, signal }).finally(() => clearTimeout(timer));
  }));
  assert.ok(Date.now() - started < 8000);
});
test('task deadline aborts process even when campaign remains active', async () => {
  const f = fixture(), started = Date.now();
  await assert.rejects(f.run(signal => runBoundedProcess({ executable: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'], cwd: process.cwd(), timeoutMilliseconds: 10000, signal }), 101));
  assert.ok(Date.now() - started < 8000);
});
