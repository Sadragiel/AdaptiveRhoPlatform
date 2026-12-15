import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';
import { assertPilotMonitorItemBytes } from '../lib/scientific-pilot-monitor-items.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const now = 1_800_000_000, hash = `sha256:${'a'.repeat(64)}`;
const envelope: CampaignEnvelopeV2 = { version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
  maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2,
  stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: hash, taskDeadlineSeconds: 60 }])) as CampaignEnvelopeV2['stages'],
  stopGraceSeconds: 60, overheadMicroUsd: 1000, maximumMicroUsd: 1_000_000 };
const rates = { id: 'synthetic', validUntilEpochSeconds: now + 10000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
function fixture() {
  let row: any, monthly: any, active = 0, calls: any[] = [], retry = 1, time = now;
  const client = { config: { maxAttempts: async () => retry }, async send(c: any) {
    calls.push(c); const i = c.input;
    if (c.constructor.name === 'GetCommand') return { Item: i.Key.pk.startsWith('MONTH#') ? monthly : i.Key.sk === 'CAPACITY' ? { active } : row };
    const delta = i.TransactItems.find((x: any) => x.Update?.Key.sk === 'CAPACITY')?.Update.ExpressionAttributeValues[':delta'];
    if (delta) active += delta;
    row = i.TransactItems.find((x: any) => x.Put?.Item.pk.startsWith('SCIENTIFIC_CAMPAIGN#'))?.Put.Item;
    return {};
  } } as any;
  return { store: new ScientificCampaignStoreV2(client, 'local', () => time), calls,
    row: () => row, setMonthly: (v: any) => { monthly = v; }, retries: () => { retry = 2; },
    expire: () => { time = now + 10001; } };
}
test('registration debits shared monthly key and insert-only record in one transaction', async () => {
  const f = fixture(); await f.store.register('v2-fixture', hash, envelope, rates, now + 9000);
  const tx = f.calls.find(c => c.constructor.name === 'TransactWriteCommand').input.TransactItems;
  assert.equal(tx.length, 3); assert.equal(tx[0].Update.Key.sk, 'EXECUTION_RESERVATIONS');
  assert.equal(tx[2].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal((await f.store.inspect('v2-fixture')).state.attempts.length, 0);
});
test('malformed/over-cap counters, retrying clients and expired rates never write', async () => {
  for (const value of [{}, { reserved_micro_usd: -1 }, { reserved_micro_usd: 4000000 }]) {
    const f = fixture(); f.setMonthly(value);
    await assert.rejects(f.store.register('v2-fixture', hash, envelope, rates, now + 9000));
    assert.ok(!f.calls.some(c => c.constructor.name === 'TransactWriteCommand'));
  }
  const f = fixture(); f.retries();
  await assert.rejects(f.store.register('v2-fixture', hash, envelope, rates, now + 9000), /retries/);
  assert.ok(!f.calls.some(c => c.constructor.name === 'TransactWriteCommand'));
});
test('an exact monthly ledger override admits below $8 and is fenced in the transaction', async () => {
  const f = fixture(); f.setMonthly({ reserved_micro_usd: 7_000_000, cap_micro_usd: 8_000_000 });
  await f.store.register('v2-fixture', hash, envelope, rates, now + 9000);
  const update = f.calls.find(c => c.constructor.name === 'TransactWriteCommand').input.TransactItems[0].Update;
  assert.match(update.ConditionExpression, /cap_micro_usd = :cap/);
  assert.equal(update.ExpressionAttributeValues[':cap'], 8_000_000);
});
test('corrupt persisted bytes fail closed; historical inspection survives rate expiry', async () => {
  const f = fixture(); await f.store.register('v2-fixture', hash, envelope, rates, now + 9000);
  f.expire(); assert.equal((await f.store.inspect('v2-fixture')).revision, 0);
  await assert.rejects(f.store.reserve('v2-fixture', 'a', 'generation'));
  f.row().canonical += ' ';
  await assert.rejects(f.store.inspect('v2-fixture'), /corrupt/);
});

function pilotEnvelope(): CampaignEnvelopeV2 {
  const result = structuredClone(envelope);
  result.stopGraceSeconds = 30;
  result.stages.execution.taskDeadlineSeconds = 6000;
  result.pilotTiming = { version: '14B.pilot-timing.3', timing: {
    campaign: 'v2-pilot-fixture', configurationHash: hash, unitsPerShard: 44, unitSeconds: 120,
    workerSeconds: 6000, workerPreparationAndPublicationSeconds: 720, executionCollectionWaitSeconds: 140,
    executionLaunchWorkflowSeconds: 6600, executionWaitSeconds: 110, executionObserverSeconds: 6800,
    executionParentSeconds: 7000, parentSeconds: 11800,
  }};
  return result;
}

test('priced pilot registration checks eventual eight-attempt state before debit, including UTF-8 bytes', async () => {
  const longRates = { ...rates, validUntilEpochSeconds: now + 20000 };
  const large = fixture(), e = { ...pilotEnvelope(), extra: '界'.repeat(2100) };
  await assert.rejects(large.store.register('v2-pilot-fixture', hash, e, longRates, now + 13000), /priced size/);
  assert.ok(!large.calls.some(c => c.constructor.name === 'TransactWriteCommand'));
  assert.throws(() => assertPilotMonitorItemBytes('binding', { canonical: '界'.repeat(7000) }), /priced size/);
  assert.throws(() => assertPilotMonitorItemBytes('claim', { canonical: 'a'.repeat(4000) }), /priced size/);
});

test('priced pilot handles full-length attempt IDs and STOPPED transitions without breaking the bound', async () => {
  const f = fixture(), id = 'v2-pilot-fixture';
  await f.store.register(id, hash, pilotEnvelope(), { ...rates, validUntilEpochSeconds: now + 20000 }, now + 13000);
  for (const [i, stage] of [...scientificStagesV2, 'execution', 'execution'].entries()) {
    const attempt = String(i).repeat(128);
    const taskArn = 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + String(i).repeat(32);
    assert.equal((await f.store.reserve(id, attempt, stage as (typeof scientificStagesV2)[number])).created, true);
    await f.store.attach(id, attempt, taskArn);
    await f.store.releaseStopped(id, attempt, { taskArn, lastStatus: 'STOPPED' });
    assertPilotMonitorItemBytes('campaign', f.row());
  }
  assert.equal((await f.store.inspect(id)).state.attempts.length, 8);
  const row = f.row(), payload = JSON.parse(row.canonical);
  payload.registration.envelope.extra = '界'.repeat(3000);
  row.canonical = JSON.stringify(payload);
  row.digest = contentHash(Buffer.from(row.canonical));
  await assert.rejects(f.store.inspect(id), /priced size/);
});
