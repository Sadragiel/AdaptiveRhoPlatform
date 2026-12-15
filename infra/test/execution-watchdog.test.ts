import assert from 'node:assert/strict';
import test from 'node:test';
import { enforceStop, ObservedTask, WatchdogPort, WatchdogRecord } from '../lib/execution-watchdog.js';
const scope = { experimentId: 'pilot-test', clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
  configurationHash: `sha256:${'a'.repeat(64)}` };
const record: WatchdogRecord = { ...scope, cancelled: true, deadlineEpochSeconds: 1600,
  taskDeadlineSeconds: 300, stopGraceSeconds: 60, stopRequestedAt: {} };
function task(id: string): ObservedTask { return { ...scope, taskArn: `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${id.repeat(32)}`,
  status: 'RUNNING', createdEpochSeconds: 900 }; }
function fake(tasks: ObservedTask[]) {
  const calls: string[] = [];
  const port: WatchdogPort = { async latchStop() { calls.push('latch'); }, async listAllTasks() { calls.push('list'); return tasks; },
    async recordStopIntent(_s, arn) { calls.push(`intent:${arn}`); }, async stopTask(_c, arn) { calls.push(`stop:${arn}`); } };
  return { port, calls };
}
test('cancel latches admission before stop and never stops unrelated tasks', async () => {
  const owned = task('a'), other = { ...task('b'), experimentId: 'unrelated' };
  const { port, calls } = fake([owned, other]);
  const result = await enforceStop(record, 1000, port);
  assert.deepEqual(calls, ['latch', 'list', `intent:${owned.taskArn}`, `stop:${owned.taskArn}`]);
  assert.equal(result.confirmedStopped, false);
  assert.deepEqual(result.stopRequested, [owned.taskArn]);
});
test('deadline includes PENDING tasks and latches whole experiment', async () => {
  const { port, calls } = fake([{ ...task('a'), status: 'PENDING', createdEpochSeconds: 700 }]);
  assert.equal((await enforceStop({ ...record, cancelled: false }, 1000, port)).stopLatched, true);
  assert.equal(calls[1], 'latch');
});
test('stop failures do not abandon other tasks and are not reported as confirmed', async () => {
  const a = task('a'), b = task('b'), { port } = fake([a, b]);
  port.stopTask = async (_c, arn) => { if (arn === a.taskArn) throw new Error('denied'); };
  const result = await enforceStop(record, 1000, port);
  assert.deepEqual(result.failed, [a.taskArn]); assert.deepEqual(result.stopRequested, [b.taskArn]);
  assert.equal(result.confirmedStopped, false);
});
test('crash resume repeats stop without resetting grace timer', async () => {
  const a = task('a'), { port, calls } = fake([a]);
  const result = await enforceStop({ ...record, stopRequestedAt: { [a.taskArn]: 900 } }, 1000, port);
  assert.deepEqual(result.graceExceeded, [a.taskArn]);
  assert.ok(!calls.some(c => c.startsWith('intent:')));
});
test('failed inventory or latch rejects, never claims successful shutdown', async () => {
  const { port, calls } = fake([task('a')]);
  port.latchStop = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(enforceStop(record, 1000, port)); assert.deepEqual(calls, []);
  port.latchStop = async () => {};
  port.listAllTasks = async () => { throw new Error('pagination failure'); };
  await assert.rejects(enforceStop(record, 1000, port));
});
test('invalid inventory rejected before any task stop; stopped inventory confirms shutdown', async () => {
  const { port, calls } = fake([{ ...task('a'), createdEpochSeconds: 1001 }]);
  await assert.rejects(enforceStop(record, 1000, port));
  assert.ok(!calls.some(c => c.startsWith('stop:')));
  assert.equal((await enforceStop(record, 1000, fake([{ ...task('a'), status: 'STOPPED' }]).port)).confirmedStopped, true);
});
