import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochReservation } from '../lib/epoch-reservation.js';
import { EpochTransition } from '../lib/epoch-transition.js';
import { EpochPlanRegistry } from '../lib/epoch-plan-registry.js';
import { EpochLaunchPreparation } from '../lib/epoch-launch-preparation.js';
import { fixture, encode } from './epoch-result-fixture.js';

function setup(t: any) {
  const f = fixture(), target = JSON.parse(f.expected.canonicalPlan);
  const slot: any = { token: f.expected.launchToken, status: 'RESERVED', wire_plan_hash: f.expected.wireHash, reserved_at: 1000 };
  const root: any = { cancelled: false, envelope_hash: 'hash', reserved_micro_usd: 10, admission: { envelope: { imageDigest: f.expected.imageDigest } } };
  t.mock.method(EpochReservation.prototype, 'inspect', async () => slot);
  t.mock.method(EpochTransition.prototype, 'inspect', async () => ({ target }));
  t.mock.method(EpochPlanRegistry.prototype, 'inspect', async () => ({ rootAdmissionId: 'root', prepared: { envelope_hash: 'hash', reserved_micro_usd: 10 } }));
  const writes: any[] = [];
  const doc = { async send(command: any) {
    if (command.input.TransactItems) { writes.push(command.input); return {}; }
    return { Item: root };
  } } as unknown as DynamoDBDocumentClient;
  const runtime = { codeRevision: f.expected.codeRevision, workerDllSha256: f.expected.workerDllSha256 };
  const service = new EpochLaunchPreparation(doc, 'local-table');
  const run = (now = 1000) => service.prepare(target.campaign_id, 0, f.expected.launchToken, encode(f.input), runtime, now);
  return { ...f, target, slot, root, writes, runtime, service, run };
}
test('launch preparation derives pinned identities and commits existing result-store guards only', async t => {
  const f = setup(t), expected = await f.run();
  assert.equal(expected.rootAdmissionId, 'root'); assert.equal(expected.imageDigest, f.root.admission.envelope.imageDigest);
  assert.equal(expected.wireHash, f.slot.wire_plan_hash); assert.ok(Object.isFrozen(expected));
  const items = f.writes[0].TransactItems;
  assert.equal(items.length, 4); assert.ok(items.slice(0, 3).every((x: any) => x.ConditionCheck));
  assert.equal(items[3].Put.Item.sk, `EXPECTED#${f.expected.launchToken}`);
  assert.equal(items[3].Put.ConditionExpression, 'attribute_not_exists(pk)');
});
test('wrong token, stale reservation, attached/stopped slot and cancelled root reject without writes', async t => {
  const f = setup(t);
  await assert.rejects(f.run(1061)); await assert.rejects(f.run(999));
  f.slot.task_arn = 'already-dispatched'; await assert.rejects(f.run()); delete f.slot.task_arn;
  f.slot.status = 'STOPPED'; await assert.rejects(f.run()); f.slot.status = 'RESERVED';
  f.slot.token = 'other'; await assert.rejects(f.run()); f.slot.token = f.expected.launchToken;
  f.root.cancelled = true; await assert.rejects(f.run());
  assert.equal(f.writes.length, 0);
});
test('input provenance mismatch fails before preparation write', async t => {
  const f = setup(t); f.input.experiment_id = 'foreign';
  await assert.rejects(f.run()); assert.equal(f.writes.length, 0);
});
