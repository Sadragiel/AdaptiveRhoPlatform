/** Offline worksheet only. API calls are not DynamoDB billable units.
 * No credentials, SDK clients, scope mutation or launch authorization. */
import {costMicroUsdV2, dynamoReadHalfUnitsV2, dynamoWriteUnitsV2} from './scientific-request-volume-v2.js';
import {adaptiveGatewayCallsPerStart} from './adaptive-worker-limits.js';

const integer = (n: number, min = 0) => {
  if (!Number.isSafeInteger(n) || n < min) throw Error('invalid cost inventory integer');
};
export interface DynamoCostItem {
  label: string;
  calls: number;
  /** Full item including attributes; updates must use max(before, after).
   * JSON canonical length alone is NOT a complete DynamoDB item size. */
  itemBytes: number;
  operation: 'strong-read' | 'write' | 'transaction-write' | 'transaction-condition';
}
export function priceAdaptiveDynamoItems(items: readonly DynamoCostItem[], prices: {readNanoUsd: number; writeNanoUsd: number}) {
  integer(prices.readNanoUsd, 1); integer(prices.writeNanoUsd, 1);
  if (!items.length || new Set(items.map(x => x.label)).size !== items.length) throw Error('empty or duplicate inventory');
  const lines = items.map(x => {
    if (!x.label || /[\r\n]/.test(x.label)) throw Error('invalid cost line');
    integer(x.calls); integer(x.itemBytes);
    if (x.itemBytes > 409600) throw Error('DynamoDB item exceeds service limit');
    const reads = x.operation === 'strong-read';
    if (!['strong-read', 'write', 'transaction-write', 'transaction-condition'].includes(x.operation)) throw Error('invalid item operation');
    const units = reads ? dynamoReadHalfUnitsV2(x.itemBytes, x.calls, 'strong') / 2 :
      dynamoWriteUnitsV2(x.itemBytes, x.calls, x.operation !== 'write');
    return {...x, unit: reads ? 'RRU' as const : 'WRU' as const, units,
      microUsd: costMicroUsdV2(units, reads ? prices.readNanoUsd : prices.writeNanoUsd)};
  });
  const microUsd = lines.reduce((n, x) => n + x.microUsd, 0); integer(microUsd);
  return {lines, microUsd, invoiceCeilingGuaranteed: false as const};
}

/** Isolate the overlooked gateway item amplification. This is a subset of a
 * planning model at the supplied item sizes, NOT a lower bound on a real bill.
 * Sources: gateway -> sessions.inspect/fundingStatus; inbox.guards/claim/append.
 * A successful progress append updates the full BOOTSTRAP item, not just its
 * sequence attribute. Replays/failed calls are conservatively allowed the same
 * charge. Other registry/session reads and other hosts are explicitly omitted. */
export function adaptiveGatewayItemSensitivity(i: {
  starts: number; samples: number; sessionItemBytes: number; bootstrapItemBytes: number;
  grantItemBytes: number; healthItemBytes: number; sampleItemBytes: number;
  parentReserveMicroUsd: number; adaptiveComputeMicroUsd: number;
  readNanoUsd: number; writeNanoUsd: number;
}) {
  for (const n of [i.starts, i.samples, i.sessionItemBytes, i.bootstrapItemBytes, i.grantItemBytes,
    i.healthItemBytes, i.sampleItemBytes, i.parentReserveMicroUsd, i.adaptiveComputeMicroUsd]) integer(n, 1);
  if (i.starts > 16 || i.samples < 2 || i.samples > 128 || i.parentReserveMicroUsd > 1000000) throw Error('unbounded sensitivity');
  const calls = i.starts * adaptiveGatewayCallsPerStart(i.samples), progress = i.starts * i.samples;
  const priced = priceAdaptiveDynamoItems([
    {label: 'session-reads-twice-per-gateway', calls: 2 * calls, itemBytes: i.sessionItemBytes, operation: 'strong-read'},
    {label: 'guard-session', calls, itemBytes: i.sessionItemBytes, operation: 'transaction-condition'},
    {label: 'guard-grant', calls, itemBytes: i.grantItemBytes, operation: 'transaction-condition'},
    {label: 'guard-health', calls, itemBytes: i.healthItemBytes, operation: 'transaction-condition'},
    {label: 'bootstrap-insert', calls: i.starts, itemBytes: i.bootstrapItemBytes, operation: 'transaction-write'},
    {label: 'bootstrap-progress-cursor-update', calls: progress, itemBytes: i.bootstrapItemBytes, operation: 'transaction-write'},
    {label: 'progress-insert', calls: progress, itemBytes: i.sampleItemBytes, operation: 'transaction-write'},
  ], i);
  const subtotal = i.parentReserveMicroUsd + i.adaptiveComputeMicroUsd + priced.microUsd;
  return {calls, progress, ...priced, partialCombinedMicroUsd: subtotal,
    remainingForOmittedMicroUsd: 1000000 - subtotal,
    status: subtotal > 1000000 ? 'REJECT_THIS_PLANNING_SCENARIO' as const : 'INCOMPLETE_NOT_PASS' as const,
    omissions: ['other gateway reads', 'registry reads', 'controller/watchdog/completion/admission DynamoDB',
      'worker distinguished points', 'S3/KMS', 'logs/network/retention', 'deployment and idle background'],
    financialPass: false as const, launchAuthorized: false as const};
}

/** Five real-sized hosts and worker envelope, before non-compute services.
 * The scheduler timeout is not a bound on Lambda execution after SFN timeout:
 * price at least the configured Lambda Timeout. No free tier/Spot discount. */
export function adaptiveHostCostScenario(i: {
  starts: number; samples: number; ticks: number; windowSeconds: number;
  initializationSeconds: number; controllerTimeoutSeconds: number; completionTimeoutSeconds: number;
}) {
  for (const n of Object.values(i)) integer(n, 1);
  if (i.starts > 8 || i.samples < 2 || i.samples > 128 || i.ticks > 128 || i.windowSeconds > 3600 ||
    i.initializationSeconds > 120 || i.controllerTimeoutSeconds < 120 || i.controllerTimeoutSeconds > 125 ||
    i.completionTimeoutSeconds < 120 || i.completionTimeoutSeconds > 125) throw Error('unsupported saved-host scenario');
  const profiles = {
    controller: {calls: i.ticks, memoryMiB: 512, timeoutSeconds: i.controllerTimeoutSeconds},
    gateway: {calls: i.starts * adaptiveGatewayCallsPerStart(i.samples), memoryMiB: 512, timeoutSeconds: 15},
    watchdog: {calls: Math.ceil((i.windowSeconds + 60 + 30) / 60) + 2, memoryMiB: 512, timeoutSeconds: 55},
    completion: {calls: 2, memoryMiB: 512, timeoutSeconds: i.completionTimeoutSeconds},
    admission: {calls: 1, memoryMiB: 512, timeoutSeconds: 120},
  };
  const lambdas = Object.fromEntries(Object.entries(profiles).map(([k, p]) => [k,
    {...p, initializationSeconds: i.initializationSeconds,
      microUsd: p.calls * (Math.ceil(p.memoryMiB / 1024 * (p.timeoutSeconds + i.initializationSeconds) * 17) + 1)}]));
  const workersMicroUsd = i.starts * 150 * (12 + 2 * 2 + 2);
  const transitionsMicroUsd = (3 * i.ticks + 12) * 25;
  return {lambdas, workersMicroUsd, transitionsMicroUsd,
    microUsd: workersMicroUsd + transitionsMicroUsd + Object.values(lambdas).reduce((n, p) => n + p.microUsd, 0),
    planningOnly: true, financialPass: false, launchAuthorized: false};
}
