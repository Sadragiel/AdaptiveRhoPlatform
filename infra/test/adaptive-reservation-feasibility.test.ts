import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewAdaptiveReservationFeasibility as review, type AdaptiveReservationFeasibility} from '../lib/adaptive-reservation-feasibility.js';

const input = (): AdaptiveReservationFeasibility => ({
  parentReservedMicroUsd: 973440, maximumCombinedMicroUsd: 1000000,
  maximumStarts: 8, maximumWorkers: 2, maximumSamples: 2, taskSeconds: 60, stopGraceSeconds: 30,
  imageDigest: 'sha256:' + 'a'.repeat(64), now: 1000,
  rates: {id: 'TEST_ROUNDED_RATES_NOT_AUTHORITY', validUntilEpochSeconds: 2000,
    cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2},
  gateway: {memoryMiB: 512, timeoutSeconds: 15, initializationSeconds: 1},
  lambdaGiBSecondMicroUsd: 17, lambdaRequestMicroUsd: 1,
});

test('even minimum permitted sample/init allowances reject unchanged parent reserve', () => {
  const i = input(), before = structuredClone(i), r = review(i);
  assert.deepEqual(i, before);
  assert.equal(r.billableSecondsPerStart, 150);
  assert.equal(r.workerReserveMicroUsd, 21600);
  assert.equal(r.gatewayCalls, 128);
  assert.equal(r.gatewayPerCallMicroUsd, 137);
  assert.equal(r.gatewayReserveMicroUsd, 17536);
  assert.equal(r.partialCombinedReserveMicroUsd, 1012576);
  assert.equal(r.excessMicroUsd, 12576);
  assert.equal(r.verdict, 'REJECT_EXISTING_RESERVE_COMBINATION');
  assert.equal(r.fullCostReviewed, false); assert.equal(r.actualBillLowerBound, false);
  assert.equal(r.launchAuthorized, false); assert.equal(r.billingVerified, false);
});
test('more samples or initialization allowance never hide the reserve problem', () => {
  const i = input(); i.maximumSamples = 16;
  assert.equal(review(i).partialCombinedReserveMicroUsd, 1043264);
  i.gateway.initializationSeconds = 10;
  assert.equal(review(i).gatewayPerCallMicroUsd, 214);
  assert.equal(review(i).partialCombinedReserveMicroUsd, 1070368);
});
test('remaining room is inconclusive, not an approval or a full-cost PASS', () => {
  const i = input(); i.parentReservedMicroUsd = 500000;
  const r = review(i);
  assert.equal(r.verdict, 'INCONCLUSIVE_PARTIAL_BOUND'); assert.equal(r.fullCostReviewed, false);
  assert.equal(r.launchAuthorized, false); assert(r.omitted.includes('dynamodb'));
});
test('the actual controller parser minimum of two samples is reflected by the diagnostic', () => {
  const i = input(); i.maximumSamples = 1; assert.throws(() => review(i));
  i.maximumSamples = 129; assert.throws(() => review(i));
  for (let s = 2; s <= 128; s++) {
    i.maximumSamples = s;
    assert(review(i).partialCombinedReserveMicroUsd >= 1012576);
  }
});
const invalid: Record<string, (i: any) => void> = {
  freeInit: i => i.gateway.initializationSeconds = 0,
  freeRequests: i => i.lambdaRequestMicroUsd = 0,
  fractionalRates: i => i.lambdaGiBSecondMicroUsd = 16.6667,
  freeTier: i => i.freeTier = true,
  deadline: i => i.rates.validUntilEpochSeconds = i.now,
  zeroParent: i => i.parentReservedMicroUsd = 0,
  higherCap: i => i.maximumCombinedMicroUsd = 1500000,
  invalidMemory: i => i.gateway.memoryMiB = 513,
  tooManyWorkers: i => i.maximumWorkers = 3,
  insufficientStarts: i => i.maximumStarts = 1,
  overflow: i => i.gateway.timeoutSeconds = Number.MAX_SAFE_INTEGER,
};
for (const [name, mutate] of Object.entries(invalid)) test('refuses ' + name, () => {
  const i = input(); mutate(i); assert.throws(() => review(i));
});
