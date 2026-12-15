import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochDrain } from '../lib/epoch-drain.js';
import { EpochDecisionStore } from '../lib/epoch-decision-store.js';

const campaign = 'local-campaign', hash = `sha256:${'a'.repeat(64)}`, wire = `sha256:${'b'.repeat(64)}`;
const cluster = `arn:aws:ecs:us-east-1:${'0'.repeat(12)}:cluster/adaptive-rho-dev-execution`;
function fixture(t: any) {
  const current: any = { revision: 1, journalHash: hash, replay: { state: { pending: {}, plan: { maximum_total_starts: 3, deadline_unix_seconds: 2000 } } },
    binding: { rootAdmissionId: 'root', prepared: { wire_plan_hash: wire, envelope_hash: 'envelope' } } };
  t.mock.method(EpochDecisionStore.prototype, 'inspect', async () => current);
  const root: any = { starts: 0, active: 0, cancelled: false, envelope_hash: 'envelope', admission: { clusterArn: cluster },
    epoch_drain: { version: '14B.epoch-drain.1', campaign, source_wire_hash: wire, decision_hash: hash, decision_revision: 1 } };
  const result: any = { Items: [] }; const writes: any[] = []; let reads = 0;
  const hook = { afterRead: () => {} };
  const doc = { async send(command: any) {
    if (command.input.TransactItems) { writes.push(command.input); return {}; }
    assert.equal(command.input.ConsistentRead, true);
    if (command.constructor.name === 'QueryCommand') { assert.equal(command.input.Limit, 4); return result; }
    reads++; const value = structuredClone(root); if (reads === 1) hook.afterRead(); return { Item: value };
  } } as unknown as DynamoDBDocumentClient;
  return { current, root, result, writes, hook, service: new EpochDrain(doc, 'local-table') };
}

test('drain transaction pins decision and blocks reservations without resetting accounting', async t => {
  const f = fixture(t); await f.service.begin(campaign, 1, hash, 1000);
  const tx = f.writes[0].TransactItems;
  assert.equal(tx.length, 2); assert.ok(tx[0].ConditionCheck);
  assert.match(tx[1].Update.ConditionExpression, /attribute_not_exists\(epoch_drain\)/);
  assert.equal(tx[1].Update.UpdateExpression, 'SET epoch_drain = :drain');
  assert.ok(!JSON.stringify(tx).includes('MONTH#'));
  await assert.rejects(f.service.begin(campaign, 0, hash, 1000));
  await assert.rejects(f.service.begin(campaign, 1, hash, 2000));
  f.current.replay.state.pending = null; await assert.rejects(f.service.begin(campaign, 1, hash, 1000));
  assert.equal(f.writes.length, 1);
});

test('zero-start and stopped inventories remain observations, never activation permission', async t => {
  const f = fixture(t);
  assert.equal((await f.service.inspect(campaign)).activationAuthorized, false);
  const token = '11111111-1111-4111-8111-111111111111';
  f.root.starts = 1;
  f.result.Items = [{ pk: 'ADMISSION#root', sk: `LAUNCH#${token}`, token, status: 'STOPPED', envelope_hash: 'envelope',
    task_arn: cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32) }];
  assert.equal((await f.service.inspect(campaign)).stoppedSlots.length, 1);
  assert.equal(f.writes.length, 0);
});

test('active, missing, uncertain, foreign and paginated inventories cannot close epoch', async t => {
  const f = fixture(t);
  f.root.active = 1; await assert.rejects(f.service.inspect(campaign), /not drained/); f.root.active = 0;
  f.root.starts = 1; await assert.rejects(f.service.inspect(campaign), /inventory/);
  const token = '11111111-1111-4111-8111-111111111111';
  const slot = { pk: 'ADMISSION#root', sk: `LAUNCH#${token}`, token, status: 'STOPPED', envelope_hash: 'envelope',
    task_arn: cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32) };
  for (const changes of [{ status: 'RESERVED' }, { task_arn: undefined }, { task_arn: 'foreign' }, { token: 'wrong' }, { envelope_hash: 'other' }]) {
    f.result.Items = [{ ...slot, ...changes }]; await assert.rejects(f.service.inspect(campaign), /inventory/);
  }
  f.result.Items = [slot]; f.result.LastEvaluatedKey = { pk: 'anything' };
  await assert.rejects(f.service.inspect(campaign), /inventory/);
});

test('cancellation or root change during inspection invalidates the observation', async t => {
  const f = fixture(t); f.hook.afterRead = () => { f.root.cancelled = true; };
  await assert.rejects(f.service.inspect(campaign), /changed during/);
});
