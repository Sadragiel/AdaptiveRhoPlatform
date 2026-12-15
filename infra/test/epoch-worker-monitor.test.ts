import assert from 'node:assert/strict';
import test from 'node:test';
import { withEpochWorkerMonitor } from '../lib/epoch-worker-monitor.js';
import { runBoundedProcess } from '../lib/scientific-worker.js';

test('monitor refuses failed initial check and rechecks before returning result', async () => {
  let executed = false;
  await assert.rejects(withEpochWorkerMonitor(async () => { throw new Error('cancelled'); }, new AbortController().signal,
    async () => { executed = true; }));
  assert.equal(executed, false);
  let checks = 0;
  await assert.rejects(withEpochWorkerMonitor(async () => { if (++checks === 2) throw new Error('cancelled after computation'); },
    new AbortController().signal, async () => 42));
  assert.equal(checks, 2);
});
test('poll failure aborts an actual bounded child process', async () => {
  let checks = 0; const start = Date.now();
  await assert.rejects(withEpochWorkerMonitor(async () => { if (++checks > 1) throw new Error('state unavailable'); },
    new AbortController().signal, signal => runBoundedProcess({ executable: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'], cwd: process.cwd(), timeoutMilliseconds: 10000, signal })));
  assert.ok(checks >= 2); assert.ok(Date.now() - start < 9000);
});
test('successful short operation leaves no running polling loop', async () => {
  let checks = 0;
  assert.equal(await withEpochWorkerMonitor(async () => { checks++; }, new AbortController().signal, async () => 42), 42);
  assert.equal(checks, 2);
});
