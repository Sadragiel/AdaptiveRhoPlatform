import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochReservation } from '../lib/epoch-reservation.js';
import { EpochTransition } from '../lib/epoch-transition.js';
import { EpochPlanRegistry } from '../lib/epoch-plan-registry.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';

const plan = JSON.parse(readFileSync(resolve(__dirname, '../../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8'));
const token = '11111111-1111-4111-8111-111111111111';
function fixture(t: any) {
  const envelope: any = { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
    maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: 3000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const estimate = estimateEnvelope(envelope, rates, 1000);
  const root: any = { starts: 1, active: 0, cancelled: false, envelope_hash: estimate.envelopeHash, reserved_micro_usd: estimate.reservedMicroUsd,
    admission: { envelope, rates, month: '1970-01', deadline: 2000, work: { experimentId: 'root' } } };
  t.mock.method(EpochTransition.prototype, 'inspect', async () => ({ target: plan, journalHash: 'journal' }));
  t.mock.method(EpochPlanRegistry.prototype, 'inspect', async () => ({ rootAdmissionId: 'root', prepared: { envelope_hash: estimate.envelopeHash } }));
  const writes: any[] = [];
  const doc = { async send(command: any) {
    if (command.input.TransactItems) { writes.push(command.input); return {}; }
    return { Item: root };
  } } as unknown as DynamoDBDocumentClient;
  return { root, writes, service: new EpochReservation(doc, 'local-table') };
}
test('target reservation uses original root, global capacity, watchdog and unique partition in one transaction', async t => {
  const f = fixture(t); const slot = await f.service.reserve(plan.campaign_id, 0, token, 1000);
  assert.equal(slot.pk, 'ADMISSION#root'); assert.equal(slot.experiment_id, plan.experiment_id);
  const items = f.writes[0].TransactItems; assert.equal(items.length, 6);
  assert.equal(items[1].ConditionCheck.Key.pk, 'WATCHDOG');
  assert.equal(items[3].Update.Key.pk, 'ADMISSION#root');
  assert.match(items[3].Update.ConditionExpression, /attribute_not_exists\(epoch_completion\)/);
  assert.equal(items[3].Update.ExpressionAttributeValues[':maxStarts'], 3);
  assert.equal(items[3].Update.ExpressionAttributeValues[':maxActive'], plan.desired_workers);
  assert.equal(items[5].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.ok(!JSON.stringify(items).includes('MONTH#'));
});
test('cancelled, expired, corrupt counters and malformed assignment requests fail without writes', async t => {
  const f = fixture(t);
  await assert.rejects(f.service.reserve(plan.campaign_id, 2, token, 1000));
  await assert.rejects(f.service.reserve(plan.campaign_id, 0, token + '\n', 1000));
  await assert.rejects(f.service.reserve(plan.campaign_id, 0, token, 2000));
  f.root.cancelled = true; await assert.rejects(f.service.reserve(plan.campaign_id, 0, token, 1000));
  f.root.cancelled = false; f.root.active = -1; await assert.rejects(f.service.reserve(plan.campaign_id, 0, token, 1000));
  f.root.active = 0; f.root.epoch_completion = 'sha256:' + 'a'.repeat(64);
  await assert.rejects(f.service.reserve(plan.campaign_id, 0, token, 1000));
  assert.equal(f.writes.length, 0);
});
