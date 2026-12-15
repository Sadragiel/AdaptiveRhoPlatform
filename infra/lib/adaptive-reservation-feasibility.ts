/** Offline rejection test for the EXISTING conservative reservation model.
 * This is a lower bound on a planning reserve, NOT a lower bound on an AWS bill.
 * It deliberately omits other positive costs: a small result cannot mean PASS.
 * No credentials, cloud I/O, ledger changes or changes to frozen runtime code. */
import assert from 'node:assert/strict';
import {estimateEnvelope, type RateSnapshot} from './execution-envelope.js';
import {adaptiveGatewayCallsPerStart} from './adaptive-worker-limits.js';

export interface AdaptiveReservationFeasibility {
  parentReservedMicroUsd: number;
  maximumCombinedMicroUsd: number;
  maximumStarts: number;
  maximumWorkers: number;
  maximumSamples: number;
  taskSeconds: number;
  stopGraceSeconds: number;
  imageDigest: string;
  rates: RateSnapshot;
  gateway: {memoryMiB: number; timeoutSeconds: number; initializationSeconds: number};
  lambdaGiBSecondMicroUsd: number;
  lambdaRequestMicroUsd: number;
  now: number;
}
const exact = (v: object, keys: string[]) => assert.deepEqual(Object.keys(v).sort(), keys.sort());
function integer(v: number, min: number, max: number) {
  assert(Number.isSafeInteger(v) && v >= min && v <= max, 'invalid feasibility bound');
}

export function reviewAdaptiveReservationFeasibility(input: AdaptiveReservationFeasibility) {
  const i = structuredClone(input);
  exact(i, ['parentReservedMicroUsd', 'maximumCombinedMicroUsd', 'maximumStarts', 'maximumWorkers',
    'maximumSamples', 'taskSeconds', 'stopGraceSeconds', 'imageDigest', 'rates', 'gateway',
    'lambdaGiBSecondMicroUsd', 'lambdaRequestMicroUsd', 'now']);
  exact(i.rates, ['id', 'validUntilEpochSeconds', 'cpuMicroUsdPerSecond',
    'memoryMicroUsdPerGiBSecond', 'ipv4MicroUsdPerSecond']);
  exact(i.gateway, ['memoryMiB', 'timeoutSeconds', 'initializationSeconds']);
  integer(i.parentReservedMicroUsd, 1, 1_000_000);
  // This diagnostic cannot change the actual USD1 admission policy.
  integer(i.maximumCombinedMicroUsd, 1, 1_000_000);
  integer(i.maximumStarts, 1, 16);
  integer(i.gateway.memoryMiB, 128, 10240);
  assert.equal(i.gateway.memoryMiB % 64, 0);
  integer(i.gateway.timeoutSeconds, 1, 900);
  integer(i.gateway.initializationSeconds, 1, 120);
  integer(i.lambdaGiBSecondMicroUsd, 1, 1_000_000);
  integer(i.lambdaRequestMicroUsd, 1, 1_000_000);
  const worker = estimateEnvelope({version: '14A.1', region: 'us-east-1', environment: 'dev',
    imageDigest: i.imageDigest, maxTaskStarts: i.maximumStarts, maxConcurrentTasks: i.maximumWorkers,
    taskDeadlineSeconds: i.taskSeconds, stopGraceSeconds: i.stopGraceSeconds, vcpu: 1, memoryGiB: 2,
    overheadMicroUsd: 1, maximumMicroUsd: 1_000_000}, i.rates, i.now);
  // Remove only the synthetic 1-microUSD argument required by estimateEnvelope.
  // No actual overhead allocation or historical reservation is subtracted.
  const workerReserveMicroUsd = worker.reservedMicroUsd - 1;
  const gatewayCalls = i.maximumStarts * adaptiveGatewayCallsPerStart(i.maximumSamples);
  const gatewayPerCallMicroUsd = Math.ceil(i.gateway.memoryMiB *
    (i.gateway.timeoutSeconds + i.gateway.initializationSeconds) * i.lambdaGiBSecondMicroUsd / 1024)
    + i.lambdaRequestMicroUsd;
  const gatewayReserveMicroUsd = gatewayCalls * gatewayPerCallMicroUsd;
  const partialAdditionalReserveMicroUsd = workerReserveMicroUsd + gatewayReserveMicroUsd;
  const partialCombinedReserveMicroUsd = i.parentReservedMicroUsd + partialAdditionalReserveMicroUsd;
  assert(Number.isSafeInteger(partialCombinedReserveMicroUsd));
  return Object.freeze({
    schemaVersion: '14B.adaptive-reservation-feasibility.1' as const,
    verdict: partialCombinedReserveMicroUsd > i.maximumCombinedMicroUsd
      ? 'REJECT_EXISTING_RESERVE_COMBINATION' as const : 'INCONCLUSIVE_PARTIAL_BOUND' as const,
    parentReservedMicroUsd: i.parentReservedMicroUsd,
    maximumCombinedMicroUsd: i.maximumCombinedMicroUsd,
    workerReserveMicroUsd, billableSecondsPerStart: worker.billableSecondsPerStart,
    gatewayCalls, gatewayPerCallMicroUsd, gatewayReserveMicroUsd,
    partialAdditionalReserveMicroUsd, partialCombinedReserveMicroUsd,
    excessMicroUsd: Math.max(0, partialCombinedReserveMicroUsd - i.maximumCombinedMicroUsd),
    omitted: ['controller', 'watchdog', 'completion', 'admission', 'step-functions',
      'dynamodb', 's3', 'kms', 'logs', 'network-excluding-worker-ipv4', 'retention'],
    fullCostReviewed: false as const, actualBillLowerBound: false as const,
    launchAuthorized: false as const, billingVerified: false as const,
  });
}
