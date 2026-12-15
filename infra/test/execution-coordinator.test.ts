import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DurableAdmission, BoundedLauncher } from '../lib/durable-execution.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';

function fixture() {
  const events: string[] = [], id = 'coordinator-fault', hash = `sha256:${'a'.repeat(64)}`;
  const row: Record<string, any> = { configuration_hash: hash, task_token: 'synthetic-token', delivered: false };
  const state = { cancelled: true, admission: { work: { configurationHash: hash }, deadline: 2000 } };
  const doc = { async send(command: any) {
    const key = command.input.Key;
    if (command.constructor.name === 'UpdateCommand') { events.push('delivered'); row.delivered = true; row.failed = true; return {}; }
    if (key.pk === `CALLBACK#${id}`) return { Item: row };
    if (key.sk === 'METADATA') return { Item: { execution_arn: `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${id}` } };
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const ledger = { async inspect() { return state; }, async latch() { events.push('latch'); },
    async externallyCancelled() { return false; } } as unknown as DurableAdmission;
  const launcher = { async launch() { throw new Error('must never launch'); } } as unknown as BoundedLauncher;
  const artifacts = { async get() { throw new Error('must not read artifacts'); }, async put() { throw new Error('must not write artifacts'); } };
  const callbacks = { async heartbeat() { throw new Error('must not heartbeat'); }, async complete() { throw new Error('must not succeed'); },
    async fail() { events.push('failure-callback'); } };
  let executionStatus = 'FAILED';
  const sfn = { async send(command: any) { assert.equal(command.constructor.name, 'DescribeExecutionCommand');
    events.push('describe'); return { status: executionStatus }; } } as unknown as SFNClient;
  return { events, row, state, callbacks, setStatus(value: string) { executionStatus = value; },
    coordinator: new ExecutionCoordinator(doc, ledger, launcher, artifacts, callbacks, sfn) };
}
test('cancellation latches before callback and terminal replay performs no further work', async () => {
  const f = fixture(); assert.equal(await f.coordinator.tick('coordinator-fault', 1000), 'failed');
  assert.deepEqual(f.events, ['latch', 'failure-callback', 'delivered']);
  assert.equal(await f.coordinator.tick('coordinator-fault', 1001), 'failed');
  assert.equal(f.events.length, 3);
});
test('deadline terminates uncancelled admission without starting workers', async () => {
  const f = fixture(); f.state.cancelled = false;
  assert.equal(await f.coordinator.tick('coordinator-fault', 2000), 'failed');
  assert.equal(f.events[0], 'latch');
});
test('lost failure response stays undelivered until expired token has terminal workflow proof', async () => {
  const f = fixture();
  f.callbacks.fail = async () => { throw new Error('uncertain failure response'); };
  await assert.rejects(f.coordinator.tick('coordinator-fault', 1000), /uncertain/);
  assert.equal(f.row.delivered, false);
  f.callbacks.fail = async () => { throw Object.assign(new Error('synthetic'), { name: 'TaskDoesNotExist' }); };
  assert.equal(await f.coordinator.tick('coordinator-fault', 1001), 'failed');
  assert.ok(f.events.indexOf('describe') < f.events.indexOf('delivered'));
});
test('running or successful workflow cannot prove an expired failure callback', async () => {
  for (const status of ['RUNNING', 'SUCCEEDED']) {
    const f = fixture(); f.setStatus(status);
    f.callbacks.fail = async () => { throw Object.assign(new Error('synthetic'), { name: 'TaskTimedOut' }); };
    await assert.rejects(f.coordinator.tick('coordinator-fault', 1000), /not reconciled/);
    assert.equal(f.row.delivered, false);
  }
});
