import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochDecisionStore } from '../lib/epoch-decision-store.js';
import { EpochPlanRegistry } from '../lib/epoch-plan-registry.js';
import { serializeEpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';
import { replayEpochJournal, appendEpochActivation } from '../lib/epoch-decision-journal.js';

const dir = resolve(__dirname, '../../schemas/examples/v14b');
const plan = JSON.parse(readFileSync(resolve(dir, 'epoch-work-plan.example.json'), 'utf8'));
const { decision } = JSON.parse(readFileSync(resolve(dir, 'controller-scale-down.expected.json'), 'utf8'));
async function setup() {
  const rows = new Map<string, any>(); const writes: any[] = [];
  const client = { async send(command: any) {
    if (command.input.TransactItems) {
      writes.push(command.input);
      for (const part of command.input.TransactItems) if (part.Put) rows.set(part.Put.Item.sk, structuredClone(part.Put.Item));
      return {};
    }
    assert.equal(command.input.ConsistentRead, true);
    return { Item: structuredClone(rows.get(command.input.Key.sk)) };
  } } as unknown as DynamoDBDocumentClient;
  await new EpochPlanRegistry(client, 'local-table').bindInitial(serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), {
    work: { experimentId: plan.experiment_id, configurationHash: plan.configuration_hash, taskClass: 'execution' }, deadline: 2000,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
      maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
      vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 },
    rates: { id: 'local-synthetic', validUntilEpochSeconds: 3000, cpuMicroUsdPerSecond: 1,
      memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 } }, 1000);
  const store = new EpochDecisionStore(client, 'local-table');
  await store.initialize(plan.campaign_id, 1000);
  return { store, rows, writes };
}

test('decision persistence appends only journal with root and binding conditions, never ledger mutation', async () => {
  const { store, writes } = await setup();
  const initial = await store.inspect(plan.campaign_id);
  await store.append(plan.campaign_id, initial.revision, initial.journalHash, decision, 1001);
  const request = writes.at(-1);
  assert.equal(request.TransactItems.length, 3);
  assert.ok(request.TransactItems[0].ConditionCheck);
  assert.ok(request.TransactItems[1].ConditionCheck);
  assert.match(request.TransactItems[2].Put.ConditionExpression, /#r = :r AND #h = :h/);
  assert.equal(request.TransactItems[2].Put.Item.sk, 'DECISION_JOURNAL');
  assert.ok(!JSON.stringify(request).includes('MONTH#'));
  const current = await store.inspect(plan.campaign_id);
  assert.equal(current.replay.state.plan.epoch_id, plan.epoch_id);
  assert.equal(current.replay.state.pending!.target.desired_workers, 1);
  const count = writes.length;
  await store.append(plan.campaign_id, current.revision, current.journalHash, decision, 3000);
  assert.equal(writes.length, count);
  await assert.rejects(store.append(plan.campaign_id, 0, initial.journalHash, decision, 1002), /stale/);
});

test('corrupted digest, revision, cached state and forged activation cannot be loaded', async () => {
  const { store, rows } = await setup();
  const initial = await store.inspect(plan.campaign_id);
  await store.append(plan.campaign_id, 0, initial.journalHash, decision, 1001);
  const saved = structuredClone(rows.get('DECISION_JOURNAL'));
  for (const change of [{ journal_hash: 'bad' }, { revision: 0 }, { cachedState: {} }, { root_admission_id: 'other' }]) {
    rows.set('DECISION_JOURNAL', { ...saved, ...change });
    await assert.rejects(store.inspect(plan.campaign_id));
  }
  rows.set('DECISION_JOURNAL', saved);
  const current = await store.inspect(plan.campaign_id);
  const forged = replayEpochJournal(appendEpochActivation(current.replay.journal, {
    sourceWireHash: epochWorkPlanHash(plan), terminal: true, totalStarts: 1, activeReservations: 0, runningTasks: 0,
  }, 1002));
  rows.set('DECISION_JOURNAL', { ...saved, revision: 2, canonical: forged.canonical, journal_hash: forged.journalHash });
  await assert.rejects(store.inspect(plan.campaign_id), /binding or revision/);
});

test('invalid tokens and expired new decisions fail without writes', async () => {
  const { store, writes } = await setup(); const initial = await store.inspect(plan.campaign_id);
  const count = writes.length;
  await assert.rejects(store.append(plan.campaign_id, -1, initial.journalHash, decision, 1000), /token/);
  await assert.rejects(store.append(plan.campaign_id, 0, initial.journalHash, decision, 2000), /deadline/);
  await assert.rejects(store.inspect('../escape'), /identifier/);
  assert.equal(writes.length, count);
});
