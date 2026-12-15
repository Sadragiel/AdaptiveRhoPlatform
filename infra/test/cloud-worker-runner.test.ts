import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { processDelivery, workerFailureRecord, WorkerPorts, WorkerRunOptions } from '../lib/cloud-worker-runner.js';
import { parseWorkMessage, workKey, contentHash } from '../lib/cloud-worker-contract.js';
import { Delivery } from '../lib/cloud-worker-transports.js';
import { InputRegistry } from '../lib/cloud-worker-inputs.js';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createInterruptionWindow } from '../lib/interruption-window.js';
const owner = '11111111-1111-4111-8111-111111111111';
const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution', task_token: 'secret-test-token',
  experiment_id: 'run-test', input: { experiment_id: 'run-test', configuration_hash: `sha256:${'a'.repeat(64)}` } }), 'execution');
const delivery: Delivery = { message, receiptHandle: 'secret-test-receipt' };
const options: WorkerRunOptions = { owner, maximumAttempts: 3, timeoutMilliseconds: 1000, heartbeatMilliseconds: 10, now: () => 1000 };
function fixture() {
  let row: any; const calls: string[] = [];
  const bytes = Buffer.from('verified-result'), hash = contentHash(bytes);
  const ref = { key: `${workKey(message)}/objects/${hash.slice(7)}`, versionId: 'v1', sha256: hash, bytes: bytes.length };
  const ports: WorkerPorts = {
    leases: { async inspect() { calls.push('inspect'); return row; },
      async claim() { calls.push('claim'); row = { status: 'RUNNING', owner, fence: 1, lease_expires: 1060 }; return { owner, fence: 1 }; },
      async heartbeat() { calls.push('lease-heartbeat'); },
      async complete(_w, _l, _n, result) { calls.push('persist'); row = { status: 'COMPLETE', result }; } },
    artifacts: { async get() { calls.push('get'); return bytes; }, async put() { calls.push('put'); return ref; } },
    callbacks: { async heartbeat() { calls.push('callback-heartbeat'); }, async complete() { calls.push('callback'); } },
    queue: { async heartbeat() { calls.push('queue-heartbeat'); }, async acknowledge() { calls.push('ack'); } },
    async resolveInput() { calls.push('resolve'); return ref; },
    handlers: { async execution() { calls.push('execute'); return bytes; } }
  };
  return { ports, calls, setRow(value: any) { row = value; } };
}

test('smoke window preserves heartbeats, cancels before computation, replacement completes', async () => {
  const work = { ...message, experimentId: 'step14b-interrupt-local-window' };
  const d = { ...delivery, message: work };
  const f = fixture(); let beats = 0;
  const abort = new AbortController();
  f.ports.leases.heartbeat = async () => { if (++beats === 3) abort.abort(); };
  f.ports.beforeExecute = createInterruptionWindow({ version: 'interruption-window-v1', work, partition: 0, holdMilliseconds: 120000 });
  await assert.rejects(processDelivery(d, f.ports, { ...options, signal: abort.signal }));
  assert.equal(beats, 3);
  for (const action of ['execute', 'put', 'persist', 'callback', 'ack']) assert.ok(!f.calls.includes(action));
  // A new fenced claim is returned by the lease adapter, not fabricated by gate.
  const replacement = fixture();
  replacement.ports.leases.claim = async () => ({ owner, fence: 2 });
  replacement.ports.beforeExecute = f.ports.beforeExecute;
  assert.equal(await processDelivery(d, replacement.ports, options), 'completed');
  assert.equal(replacement.calls.filter(x => x === 'execute').length, 1);
});

test('window timeout and heartbeat failure cannot publish or acknowledge output', async () => {
  for (const heartbeatFailure of [false, true]) {
    const f = fixture(), work = { ...message, experimentId: 'step14b-interrupt-local-window' };
    let beats = 0;
    if (heartbeatFailure) f.ports.leases.heartbeat = async () => { if (++beats > 1) throw new Error('lease lost'); };
    f.ports.beforeExecute = createInterruptionWindow({ version: 'interruption-window-v1', work, partition: 0,
      holdMilliseconds: heartbeatFailure ? 120000 : 5 });
    await assert.rejects(processDelivery({ ...delivery, message: work }, f.ports, options), /before-execute/);
    for (const action of ['execute', 'put', 'persist', 'callback', 'ack']) assert.ok(!f.calls.includes(action));
  }
});

test('completed replay bypasses instrumentation; worker deadline still cancels window', async () => {
  const f = fixture();
  await processDelivery(delivery, f.ports, options);
  f.ports.beforeExecute = async () => { throw new Error('must not run on replay'); };
  assert.equal(await processDelivery(delivery, f.ports, options), 'replayed');
  const fresh = fixture(), work = { ...message, experimentId: 'step14b-interrupt-local-window' };
  fresh.ports.beforeExecute = createInterruptionWindow({ version: 'interruption-window-v1', work, partition: 0, holdMilliseconds: 120000 });
  await assert.rejects(processDelivery({ ...delivery, message: work }, fresh.ports, { ...options, timeoutMilliseconds: 15 }));
  assert.ok(!fresh.calls.includes('execute')); assert.ok(!fresh.calls.includes('persist'));
});
test('injected failures retain safe initial-heartbeat, input and execution stages', async () => {
  for (const stage of ['initial-heartbeat', 'input', 'execute']) {
    const { ports } = fixture();
    const fail = async (): Promise<never> => { throw Object.assign(new Error('SECRET_SDK_BODY'), { name: 'AccessDeniedException' }); };
    if (stage === 'initial-heartbeat') ports.leases.heartbeat = fail;
    if (stage === 'input') ports.resolveInput = fail;
    if (stage === 'execute') ports.handlers.execution = fail;
    await assert.rejects(processDelivery(delivery, ports, options), error => {
      assert.deepEqual(workerFailureRecord(error), { event: 'bounded_worker_failed', stage, code: 'AccessDeniedException' });
      assert.ok(!JSON.stringify(error).includes('SECRET_SDK_BODY')); return true;
    });
  }
});

test('normal worker orders durable result before callback before ack', async () => {
  const { ports, calls } = fixture();
  assert.equal(await processDelivery(delivery, ports, options), 'completed');
  assert.ok(calls.indexOf('put') < calls.indexOf('persist'));
  assert.ok(calls.indexOf('persist') < calls.indexOf('callback'));
  assert.ok(calls.indexOf('callback') < calls.indexOf('ack'));
});
test('lost callback response replays stored result without recomputation', async () => {
  const { ports, calls } = fixture(); let fail = true;
  ports.callbacks.complete = async () => { calls.push('callback'); if (fail) throw new Error('secret-test-token'); };
  await assert.rejects(processDelivery(delivery, ports, options), error => {
    assert.doesNotMatch(String(error), /secret-test/); return true;
  });
  assert.ok(!calls.includes('ack')); fail = false;
  assert.equal(await processDelivery(delivery, ports, options), 'replayed');
  assert.equal(calls.filter(c => c === 'execute').length, 1);
  assert.equal(calls.filter(c => c === 'claim').length, 1);
});
test('lost acknowledgement also replays without another execution', async () => {
  const { ports, calls } = fixture(); let fail = true;
  ports.queue.acknowledge = async () => { if (fail) throw new Error('lost ack'); };
  await assert.rejects(processDelivery(delivery, ports, options)); fail = false;
  assert.equal(await processDelivery(delivery, ports, options), 'replayed');
  assert.equal(calls.filter(c => c === 'execute').length, 1);
});
test('heartbeat loss aborts handler and never completes or acknowledges', async () => {
  const { ports, calls } = fixture(); let beats = 0;
  ports.leases.heartbeat = async () => { if (++beats > 1) throw new Error('lost lease'); };
  ports.handlers.execution = async (_input, _work, signal) => { await delay(500, undefined, { signal }); return Buffer.from('late'); };
  await assert.rejects(processDelivery(delivery, ports, options));
  assert.ok(!calls.includes('persist')); assert.ok(!calls.includes('ack'));
});
test('uncertain claim only resumes same owner with live fenced lease', async () => {
  const f = fixture();
  f.ports.leases.claim = async () => { f.setRow({ status: 'RUNNING', owner, fence: 1, lease_expires: 1060 }); throw new Error('response lost'); };
  assert.equal(await processDelivery(delivery, f.ports, options), 'completed');
  const other = fixture(); other.ports.leases.claim = async () => { other.setRow({ status: 'RUNNING', owner: 'other', fence: 2, lease_expires: 1060 }); throw new Error('busy'); };
  await assert.rejects(processDelivery(delivery, other.ports, options));
  assert.ok(!other.calls.includes('execute'));
});
test('input integrity failure and unsupported handler never acknowledge', async () => {
  const { ports, calls } = fixture(); ports.artifacts.get = async () => { throw new Error('hash mismatch'); };
  await assert.rejects(processDelivery(delivery, ports, options));
  assert.ok(!calls.includes('execute')); assert.ok(!calls.includes('ack'));
  ports.handlers = {}; await assert.rejects(processDelivery(delivery, ports, options), /unsupported-stage/);
});
test('pre-cancelled delivery performs no I/O', async () => {
  const { ports, calls } = fixture(); const abort = new AbortController(); abort.abort();
  await assert.rejects(processDelivery(delivery, ports, { ...options, signal: abort.signal }));
  assert.deepEqual(calls, []);
});

test('deadline aborts a cooperative handler without committing output', async () => {
  const { ports, calls } = fixture();
  ports.handlers.execution = async (_input, _work, signal) => {
    await delay(500, undefined, { signal }); return Buffer.from('late');
  };
  await assert.rejects(processDelivery(delivery, ports, { ...options, timeoutMilliseconds: 20 }), /execute|cancelled/);
  assert.ok(!calls.includes('put')); assert.ok(!calls.includes('persist')); assert.ok(!calls.includes('ack'));
});

test('corrupt completed artifact is not replayed or recomputed', async () => {
  const f = fixture();
  f.setRow({ status: 'COMPLETE', result: {} });
  f.ports.artifacts.get = async () => { throw new Error('corrupt stored reference'); };
  await assert.rejects(processDelivery(delivery, f.ports, options), /replay-integrity/);
  for (const action of ['claim', 'execute', 'callback', 'ack']) assert.ok(!f.calls.includes(action));
});

test('lost durable completion response replays the committed result', async () => {
  const f = fixture(); const complete = f.ports.leases.complete;
  f.ports.leases.complete = async (...args) => { await complete(...args); throw new Error('response lost'); };
  await assert.rejects(processDelivery(delivery, f.ports, options), /durable-completion/);
  assert.ok(!f.calls.includes('callback')); assert.ok(!f.calls.includes('ack'));
  assert.equal(await processDelivery(delivery, f.ports, options), 'replayed');
  assert.equal(f.calls.filter(c => c === 'execute').length, 1);
});

test('runner consumes registered input and fails before computation for cancelled registry state', async () => {
  for (const active of [true, false]) {
    const f = fixture(); const ref = await f.ports.resolveInput(message); f.calls.length = 0;
    const client = { async send() { return { Responses: [
      { Item: { status: active ? 'EXECUTION_QUEUED' : 'CANCELLED', configuration_hash: message.configurationHash } },
      { Item: { pk: `EXPERIMENT#${message.experimentId}`, sk: `INPUT#${workKey(message)}`,
        schema_version: '1.0.0', experiment_id: message.experimentId, task_class: message.taskClass,
        configuration_hash: message.configurationHash, artifact: ref } }
    ] }; } } as unknown as DynamoDBDocumentClient;
    const registry = new InputRegistry(client, 'adaptive-rho-dev-control-metadata');
    f.ports.resolveInput = work => registry.resolve(work);
    if (active) assert.equal(await processDelivery(delivery, f.ports, options), 'completed');
    else {
      await assert.rejects(processDelivery(delivery, f.ports, options), /input/);
      assert.ok(!f.calls.includes('execute')); assert.ok(!f.calls.includes('ack'));
    }
  }
});
