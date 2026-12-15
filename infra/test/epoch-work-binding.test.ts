import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EpochEnvelopeInput, prepareEpochWork } from '../lib/epoch-work-binding.js';
import { EpochWorkPlan, epochWorkPlanHash, serializeEpochWorkPlan, executionProfileHash } from '../lib/epoch-work-plan.js';

const plan = JSON.parse(readFileSync(resolve(__dirname, '../../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8')) as EpochWorkPlan;
function input(): EpochEnvelopeInput {
  return { work: { experimentId: plan.experiment_id, configurationHash: plan.configuration_hash, taskClass: 'execution' },
    deadline: 2000,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
      maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
      vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 },
    rates: { id: 'synthetic-local-test-not-prices', validUntilEpochSeconds: 3000,
      cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 } };
}
const prepare = (i: EpochEnvelopeInput, p = plan, now = 1000) => prepareEpochWork(serializeEpochWorkPlan(p), epochWorkPlanHash(p), i, now);

test('canonical epoch preparation reuses reviewed cost calculation and preserves logical partitions', () => {
  const bound = prepare(input());
  assert.equal(bound.reserved_micro_usd, 2260);
  assert.deepEqual(bound.partitions, [0, 1]); assert.equal(bound.desired_workers, 2);
  assert.equal(bound.campaign_id, plan.campaign_id); assert.equal(bound.wire_plan_hash, epochWorkPlanHash(plan));
  const serial = { ...plan, desired_workers: 1 }; serial.execution_profile_hash = executionProfileHash(serial);
  assert.deepEqual(prepare(input(), serial).partitions, bound.partitions);
  assert.equal(prepare(input(), serial).reserved_micro_usd, bound.reserved_micro_usd);
  assert.ok(Object.isFrozen(bound)); assert.ok(Object.isFrozen(bound.partitions));
});

test('identity deadline start and concurrency mismatches fail before host admission', () => {
  const i = input();
  for (const bad of [
    { ...i, work: { ...i.work, experimentId: 'other' } },
    { ...i, work: { ...i.work, configurationHash: `sha256:${'c'.repeat(64)}` } },
    { ...i, work: { ...i.work, taskClass: 'generation' as const } },
    { ...i, deadline: 2100 },
    { ...i, envelope: { ...i.envelope, maxTaskStarts: 2 } },
    { ...i, envelope: { ...i.envelope, maxConcurrentTasks: 1 } },
  ]) assert.throws(() => prepare(bad));
  assert.throws(() => prepare(i, plan, 1900));
});

test('existing expense region and rate-expiry guards cannot be bypassed by valid plan', () => {
  const i = input();
  assert.throws(() => prepare({ ...i, envelope: { ...i.envelope, maximumMicroUsd: 100 } }));
  assert.throws(() => prepare({ ...i, rates: { ...i.rates, validUntilEpochSeconds: 1000 } }));
  assert.throws(() => prepare({ ...i, envelope: { ...i.envelope, region: 'eu-central-1' as 'us-east-1' } }));
  assert.throws(() => prepare({ ...i, envelope: { ...i.envelope, vcpu: 2 } }));
});
