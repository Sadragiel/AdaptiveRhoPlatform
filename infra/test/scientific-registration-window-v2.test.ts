import test from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import type { CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';

// Fixed dates model the reviewed 72-hour configuration window. All requests are
// in-memory mocks; this file never creates SDK clients or AWS credentials.
const prepared = Date.parse('2026-09-15T16:23:36Z') / 1000;
const deadline = prepared + 72 * 3600;
const earliest = deadline - 86400;
const envelope: CampaignEnvelopeV2 = {
  version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
  maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3,
  vcpu: 1, memoryGiB: 2, stopGraceSeconds: 30, overheadMicroUsd: 900000,
  maximumMicroUsd: 1000000,
  stages: Object.fromEntries(scientificStagesV2.map(s => [s, {
    imageDigest: 'sha256:' + 'a'.repeat(64), taskDeadlineSeconds: 420,
  }])) as CampaignEnvelopeV2['stages'],
};
const rates = { id: 'synthetic-window-test', validUntilEpochSeconds: deadline + 86400,
  cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 };
function fixture(now: number) {
  const calls: any[] = [];
  const client: any = { config: { maxAttempts: async () => 1 }, send: async (command: any) => {
    calls.push(command); return {};
  } };
  return { calls, store: new ScientificCampaignStoreV2(client, 'synthetic-table', () => now) };
}
test('72-hour configuration window cannot be funded immediately: rejects before all I/O', async () => {
  const f = fixture(prepared);
  await assert.rejects(f.store.register('v2-window-fixture', 'sha256:' + 'b'.repeat(64), envelope, rates, deadline), /month\/deadline/);
  assert.equal(f.calls.length, 0);
});
test('one second before the final 24-hour registration window still rejects without I/O', async () => {
  const f = fixture(earliest - 1);
  await assert.rejects(f.store.register('v2-window-fixture', 'sha256:' + 'b'.repeat(64), envelope, rates, deadline), /month\/deadline/);
  assert.equal(f.calls.length, 0);
});
test('exact final 24-hour boundary passes timing; mocked transaction retains budget and deadline', async () => {
  const f = fixture(earliest);
  await f.store.register('v2-window-fixture', 'sha256:' + 'b'.repeat(64), envelope, rates, deadline);
  assert.deepEqual(f.calls.map(x => x.constructor.name), ['GetCommand', 'TransactWriteCommand']);
  const items = f.calls[1].input.TransactItems;
  assert.equal(items[0].Update.ExpressionAttributeValues[':delta'], 973440);
  const row = items[2].Put.Item, decoded = JSON.parse(row.canonical);
  assert.equal(decoded.registration.deadline, deadline);
  assert.equal(decoded.registration.registeredAt, earliest);
  assert.equal(decoded.state.deadline, deadline);
});
test('expired configuration cannot be registered even with available monetary cap', async () => {
  const f = fixture(deadline);
  await assert.rejects(f.store.register('v2-window-fixture', 'sha256:' + 'b'.repeat(64), envelope, rates, deadline));
  assert.equal(f.calls.length, 0);
});
