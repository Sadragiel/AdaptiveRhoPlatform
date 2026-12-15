import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateEnvelope, mayLaunch, reserveMonthly, ExecutionEnvelope, RateSnapshot, LaunchState, MAX_MONTHLY_EXECUTION_CAP_MICRO_USD } from '../lib/execution-envelope.js';
const envelope: ExecutionEnvelope = { version: '14A.1', region: 'us-east-1', environment: 'dev',
  imageDigest: `sha256:${'a'.repeat(64)}`, maxTaskStarts: 4, maxConcurrentTasks: 2,
  taskDeadlineSeconds: 300, stopGraceSeconds: 60, vcpu: 1, memoryGiB: 2,
  overheadMicroUsd: 100_000, maximumMicroUsd: 1_000_000 };
// Synthetic rates for arithmetic tests; NOT a current AWS price quote.
const rates: RateSnapshot = { id: 'synthetic-fixture', validUntilEpochSeconds: 2000,
  cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 };
const state: LaunchState = { totalStarts: 0, runningTasks: 0, reservedMicroUsd: 130240,
  cancelled: false, deadlineEpochSeconds: 1600 };
test('quote includes every start/retry, memory, IP, grace and overhead', () => {
  assert.equal(estimateEnvelope(envelope, rates, 1000).reservedMicroUsd, 130240);
  assert.equal(estimateEnvelope({ ...envelope, taskDeadlineSeconds: 1, stopGraceSeconds: 1 }, rates, 1000).billableSecondsPerStart, 62);
  assert.equal(estimateEnvelope(envelope, rates, 1000).envelopeHash,
    estimateEnvelope({ ...envelope }, { ...rates }, 1001).envelopeHash);
  assert.notEqual(estimateEnvelope(envelope, rates, 1000).envelopeHash,
    estimateEnvelope({ ...envelope, maxTaskStarts: 5 }, rates, 1000).envelopeHash);
});
test('malformed, stale, oversized and under-budget configurations fail closed', () => {
  for (const change of [{ maxTaskStarts: NaN }, { maxConcurrentTasks: 3 }, { imageDigest: 'latest' },
    { taskDeadlineSeconds: Infinity }, { maxTaskStarts: 1.5 }, { memoryGiB: 4 }, { maximumMicroUsd: 1 }])
    assert.throws(() => estimateEnvelope({ ...envelope, ...change }, rates, 1000));
  assert.throws(() => estimateEnvelope(envelope, rates, 2000));
  assert.throws(() => estimateEnvelope(envelope, { ...rates, cpuMicroUsdPerSecond: 0 }, 1000));
});
test('launch decision enforces cancellation, retries, concurrency, reserved cost and deadline', () => {
  assert.equal(mayLaunch(envelope, rates, state, 1000), true);
  for (const change of [{ cancelled: true }, { totalStarts: 4 }, { totalStarts: 2, runningTasks: 2 },
    { reservedMicroUsd: 125919 }, { deadlineEpochSeconds: 1359 }])
    assert.equal(mayLaunch(envelope, rates, { ...state, ...change }, 1000), false);
  assert.throws(() => mayLaunch(envelope, rates, { ...state, runningTasks: 1 }, 1000));
});
test('monthly reservation uses integer micro-USD and never exceeds dev cap', () => {
  assert.equal(reserveMonthly(3_000_000, 1_000_000), 4_000_000);
  assert.equal(reserveMonthly(7_000_000, 1_000_000, 8_000_000), 8_000_000);
  assert.equal(reserveMonthly(8_000_000, 1_000_000, 9_000_000), 9_000_000);
  assert.equal(reserveMonthly(14_000_000, 1_000_000, 15_000_000), 15_000_000);
  assert.equal(reserveMonthly(15_000_000, 1_000_000, 16_000_000), 16_000_000);
  assert.equal(reserveMonthly(16_000_000, 1_000_000, 17_000_000), 17_000_000);
  assert.equal(reserveMonthly(17_000_000, 1_000_000, 18_000_000), 18_000_000);
  assert.equal(reserveMonthly(18_000_000, 1_000_000, 19_000_000), 19_000_000);
  assert.equal(reserveMonthly(19_000_000, 1_000_000, 20_000_000), 20_000_000);
  assert.equal(reserveMonthly(20_000_000, 1_000_000, 21_000_000), 21_000_000);
  assert.equal(reserveMonthly(21_000_000, 1_000_000, 22_000_000), 22_000_000);
  assert.equal(reserveMonthly(22_000_000, 1_000_000, 23_000_000), 23_000_000);
  assert.equal(reserveMonthly(23_000_000, 1_000_000, 24_000_000), 24_000_000);
  assert.equal(reserveMonthly(24_000_000, 1_000_000, 25_000_000), 25_000_000);
  assert.equal(reserveMonthly(25_000_000, 1_000_000, 26_000_000), 26_000_000);
  assert.equal(reserveMonthly(26_000_000, 1_000_000, 27_000_000), 27_000_000);
  assert.equal(reserveMonthly(27_000_000, 1_000_000, 28_000_000), 28_000_000);
  assert.throws(() => reserveMonthly(18_000_001, 1_000_000, 19_000_000));
  assert.throws(() => reserveMonthly(19_000_001, 1_000_000, 20_000_000));
  assert.throws(() => reserveMonthly(20_000_001, 1_000_000, 21_000_000));
  assert.throws(() => reserveMonthly(21_000_001, 1_000_000, 22_000_000));
  assert.throws(() => reserveMonthly(22_000_001, 1_000_000, 23_000_000));
  assert.throws(() => reserveMonthly(23_000_001, 1_000_000, 24_000_000));
  assert.throws(() => reserveMonthly(24_000_001, 1_000_000, 25_000_000));
  assert.throws(() => reserveMonthly(25_000_001, 1_000_000, 26_000_000));
  assert.throws(() => reserveMonthly(26_000_001, 1_000_000, 27_000_000));
  assert.throws(() => reserveMonthly(27_000_001, 1_000_000, 28_000_000));
  assert.throws(() => reserveMonthly(3_000_001, 1_000_000));
  assert.throws(() => reserveMonthly(7_000_001, 1_000_000, 8_000_000));
  assert.throws(() => reserveMonthly(8_000_001, 1_000_000, 9_000_000));
  assert.throws(() => reserveMonthly(14_000_001, 1_000_000, 15_000_000));
  assert.throws(() => reserveMonthly(0, -1));
  assert.throws(() => reserveMonthly(0, 1.1));
  assert.throws(() => reserveMonthly(0, 1, 28_000_001));
});
test('nested transport recovery campaign fits the approved 24M cumulative cap', () => {
  const current = 22_098_720;
  const oldAfterParent = reserveMonthly(current, 789_240, 23_000_000);
  assert.equal(oldAfterParent, 22_887_960);
  assert.throws(() => reserveMonthly(oldAfterParent, 167_000, 23_000_000));
  const afterParent = reserveMonthly(current, 789_240, 24_000_000);
  assert.equal(afterParent, 22_887_960);
  assert.equal(reserveMonthly(afterParent, 167_000, 24_000_000), 23_054_960);
  assert.throws(() => reserveMonthly(afterParent, 1_112_041, 24_000_000));
});
test('watchdog recovery parent and adaptive child fit the approved 25M cumulative cap', () => {
  const current = 23_677_200;
  assert.throws(() => reserveMonthly(current, 789_240, 24_000_000));
  const afterParent = reserveMonthly(current, 789_240, 25_000_000);
  assert.equal(afterParent, 24_466_440);
  assert.equal(reserveMonthly(afterParent, 167_000, 25_000_000), 24_633_440);
  assert.throws(() => reserveMonthly(afterParent, 533_561, 25_000_000));
});
test('inline-capsule recovery parent and adaptive child fit only the approved 26M cumulative cap', () => {
  const current = 24_466_440;
  assert.throws(() => reserveMonthly(current, 789_240, 25_000_000));
  const afterParent = reserveMonthly(current, 789_240, 26_000_000);
  assert.equal(afterParent, 25_255_680);
  assert.equal(reserveMonthly(afterParent, 167_000, 26_000_000), 25_422_680);
  assert.throws(() => reserveMonthly(afterParent, 744_321, 26_000_000));
});
test('observer-companion repair parent and adaptive child fit only the approved 28M cumulative cap', () => {
  const current = 26_044_920;
  assert.equal(MAX_MONTHLY_EXECUTION_CAP_MICRO_USD, 28_000_000);
  const oldParent = reserveMonthly(current, 789_240, 27_000_000);
  assert.throws(() => reserveMonthly(oldParent, 167_000, 27_000_000));
  const afterParent = reserveMonthly(current, 789_240, MAX_MONTHLY_EXECUTION_CAP_MICRO_USD);
  assert.equal(afterParent, 26_834_160);
  assert.equal(reserveMonthly(afterParent, 167_000, MAX_MONTHLY_EXECUTION_CAP_MICRO_USD), 27_001_160);
  assert.throws(() => reserveMonthly(afterParent, 1_165_841, MAX_MONTHLY_EXECUTION_CAP_MICRO_USD));
});
test('approved prospective November sequence fits only the 21M cumulative cap', () => {
  const current = 19_731_000;
  assert.throws(() => reserveMonthly(current, 789_240, 20_000_000));
  const afterParent = reserveMonthly(current, 789_240, 21_000_000);
  assert.equal(afterParent, 20_520_240);
  assert.equal(reserveMonthly(afterParent, 167_000, 21_000_000), 20_687_240);
  assert.throws(() => reserveMonthly(afterParent, 480_000, 21_000_000));
});
test('next technical E2E parent and adaptive child fit only the 22M cumulative cap', () => {
  const current = 20_520_240;
  assert.throws(() => reserveMonthly(current, 789_240, 21_000_000));
  const afterParent = reserveMonthly(current, 789_240, 22_000_000);
  assert.equal(afterParent, 21_309_480);
  assert.equal(reserveMonthly(afterParent, 167_000, 22_000_000), 21_476_480);
  assert.throws(() => reserveMonthly(afterParent, 690_521, 22_000_000));
});
