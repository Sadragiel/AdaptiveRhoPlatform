import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochPlanRegistry } from '../lib/epoch-plan-registry.js';
import { EpochEnvelopeInput } from '../lib/epoch-work-binding.js';
import { EpochWorkPlan, epochWorkPlanHash, serializeEpochWorkPlan } from '../lib/epoch-work-plan.js';

const plan = JSON.parse(readFileSync(resolve(__dirname, '../../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8')) as EpochWorkPlan;
const input: EpochEnvelopeInput = { work: { experimentId: plan.experiment_id, taskClass: 'execution', configurationHash: plan.configuration_hash },
  deadline: 2000,
  envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
    maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 },
  rates: { id: 'synthetic-test-rates', validUntilEpochSeconds: 3000, cpuMicroUsdPerSecond: 1,
    memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 } };
const canonical = serializeEpochWorkPlan(plan), hash = epochWorkPlanHash(plan);

test('initial binding uses one conditional transaction without new admission or monthly debit', async () => {
  let calls = 0; let request: any;
  const client = { async send(command: any) { calls++; request = command.input; return {}; } } as unknown as DynamoDBDocumentClient;
  const registry = new EpochPlanRegistry(client, 'local-table');
  await registry.bindInitial(canonical, hash, { ...input, privatePayload: 'must-not-persist',
    work: { ...input.work, taskToken: 'must-not-persist' } } as EpochEnvelopeInput, 1000);
  assert.equal(calls, 1); assert.equal(request.TransactItems.length, 3);
  assert.match(request.TransactItems[0].ConditionCheck.ConditionExpression, /#starts = :zero AND #active = :zero/);
  assert.equal(request.TransactItems[1].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.ok(!JSON.stringify(request).includes('MONTH#'));
  assert.ok(!JSON.stringify(request).includes('must-not-persist'));
});

test('read validates reconstructed map without relying on DynamoDB map key order', async () => {
  let row: any;
  const client = { async send(command: any) {
    if (command.input.TransactItems) row = command.input.TransactItems[1].Put.Item;
    else { assert.equal(command.input.ConsistentRead, true); return { Item: row }; }
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const registry = new EpochPlanRegistry(client, 'local-table');
  await registry.bindInitial(canonical, hash, input, 1000);
  row.prepared = Object.fromEntries(Object.entries(row.prepared).reverse());
  assert.equal((await registry.inspect(plan.campaign_id)).rootAdmissionId, plan.experiment_id);
  row.prepared.partitions = [1, 0];
  await assert.rejects(registry.inspect(plan.campaign_id), /integrity/);
});

test('uncertain writes are never retried and invalid plans fail before IO', async () => {
  let calls = 0;
  const client = { async send() { calls++; throw new Error('synthetic lost response'); } } as unknown as DynamoDBDocumentClient;
  const registry = new EpochPlanRegistry(client, 'local-table');
  await assert.rejects(registry.bindInitial(canonical, hash, input, 1000), /lost response/);
  assert.equal(calls, 1);
  await assert.rejects(registry.bindInitial(canonical, hash, { ...input, deadline: 2001 }, 1000));
  assert.equal(calls, 1);
  await assert.rejects(registry.inspect('../escape')); assert.equal(calls, 1);
});
