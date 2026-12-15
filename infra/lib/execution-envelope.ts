import { createHash } from 'node:crypto';

// Pure local safety contract. Not yet a durable launcher or AWS invoice cap.
export interface ExecutionEnvelope {
  version: '14A.1'; region: 'us-east-1'; environment: 'dev';
  imageDigest: string;
  maxTaskStarts: number; maxConcurrentTasks: number;
  taskDeadlineSeconds: number; stopGraceSeconds: number;
  vcpu: number; memoryGiB: number;
  overheadMicroUsd: number; maximumMicroUsd: number;
}
export interface RateSnapshot {
  id: string; validUntilEpochSeconds: number;
  // Rounded-UP integer micro-USD/second bounds, supplied by reviewed rate snapshot.
  cpuMicroUsdPerSecond: number; memoryMicroUsdPerGiBSecond: number;
  ipv4MicroUsdPerSecond: number;
}
export const DEFAULT_MONTHLY_EXECUTION_CAP_MICRO_USD = 4_000_000;
// The reviewed observer-companion recovery permits one exact $28 cumulative internal
// reservation ledger while the independent AWS Budget remains fixed at $15.
// Per-run bounds and the original $4 default remain unchanged.
export const MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 28_000_000;

/** A per-month override is stored on the exact MONTH#YYYY-MM ledger row.
 * Rows without the field retain the original $4 safety cap. */
export function monthlyExecutionCap(value: unknown): number {
  const cap = value === undefined ? DEFAULT_MONTHLY_EXECUTION_CAP_MICRO_USD : value;
  integer(cap as number, DEFAULT_MONTHLY_EXECUTION_CAP_MICRO_USD,
    MAX_MONTHLY_EXECUTION_CAP_MICRO_USD, 'monthly execution cap');
  return cap as number;
}
function integer(value: number, minimum: number, maximum: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`invalid ${name}`);
}
export function estimateEnvelope(e: ExecutionEnvelope, rates: RateSnapshot, now: number) {
  if (e.version !== '14A.1' || e.region !== 'us-east-1' || e.environment !== 'dev') throw new Error('unapproved execution scope');
  if (!/^sha256:[a-f0-9]{64}$/.test(e.imageDigest)) throw new Error('immutable image digest required');
  integer(e.maxTaskStarts, 1, 20, 'task starts including retries');
  integer(e.maxConcurrentTasks, 1, Math.min(2, e.maxTaskStarts), 'concurrency');
  integer(e.taskDeadlineSeconds, 1, 600, 'task deadline');
  integer(e.stopGraceSeconds, 1, 120, 'stop grace');
  // Initial dev tasks deliberately fixed at 1 vCPU / 2 GiB; expand only after review.
  if (e.vcpu !== 1 || e.memoryGiB !== 2) throw new Error('unreviewed task size');
  integer(e.overheadMicroUsd, 1, 1_000_000, 'overhead reserve');
  integer(e.maximumMicroUsd, 1, 1_000_000, 'dev experiment cap');
  integer(now, 0, Number.MAX_SAFE_INTEGER, 'current time');
  integer(rates.validUntilEpochSeconds, now + 1, Number.MAX_SAFE_INTEGER, 'rate expiry');
  if (!rates.id || !rates.id.trim()) throw new Error('rate snapshot identity required');
  for (const [name, value] of Object.entries({ cpu: rates.cpuMicroUsdPerSecond,
    memory: rates.memoryMicroUsdPerGiBSecond, ipv4: rates.ipv4MicroUsdPerSecond })) integer(value, 1, 1_000_000, `${name} rate`);
  // Include a minute of watchdog scheduling delay; not an invoice guarantee.
  const billableSecondsPerStart = Math.max(60, e.taskDeadlineSeconds + 60 + e.stopGraceSeconds);
  const perSecond = e.vcpu * rates.cpuMicroUsdPerSecond + e.memoryGiB * rates.memoryMicroUsdPerGiBSecond + rates.ipv4MicroUsdPerSecond;
  const reservedMicroUsd = e.maxTaskStarts * billableSecondsPerStart * perSecond + e.overheadMicroUsd;
  if (!Number.isSafeInteger(reservedMicroUsd) || reservedMicroUsd > e.maximumMicroUsd) throw new Error('estimate exceeds dev cap');
  // Ordered normalized fields: insertion order of input objects cannot change identity.
  const payload = ['watchdog-lag-60s-v1', e.version, e.region, e.environment, e.imageDigest, e.maxTaskStarts,
    e.maxConcurrentTasks, e.taskDeadlineSeconds, e.stopGraceSeconds, e.vcpu, e.memoryGiB,
    e.overheadMicroUsd, e.maximumMicroUsd, rates.id, rates.validUntilEpochSeconds,
    rates.cpuMicroUsdPerSecond, rates.memoryMicroUsdPerGiBSecond, rates.ipv4MicroUsdPerSecond];
  return Object.freeze({ reservedMicroUsd, billableSecondsPerStart,
    envelopeHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex') });
}

export interface LaunchState {
  totalStarts: number; runningTasks: number; reservedMicroUsd: number;
  cancelled: boolean; deadlineEpochSeconds: number;
}
// The caller must make this check and launch reservation atomic in durable storage.
// All retries count as starts. Cannot be used as a stand-alone production limiter.
export function mayLaunch(e: ExecutionEnvelope, rates: RateSnapshot, state: LaunchState, now: number): boolean {
  const estimate = estimateEnvelope(e, rates, now);
  integer(state.totalStarts, 0, Number.MAX_SAFE_INTEGER, 'total starts');
  integer(state.runningTasks, 0, state.totalStarts, 'running tasks');
  integer(state.reservedMicroUsd, 0, Number.MAX_SAFE_INTEGER, 'reserved cost');
  integer(state.deadlineEpochSeconds, 0, Number.MAX_SAFE_INTEGER, 'experiment deadline');
  if (typeof state.cancelled !== 'boolean') throw new Error('invalid cancellation flag');
  return !state.cancelled && now + e.taskDeadlineSeconds + 60 + e.stopGraceSeconds <= state.deadlineEpochSeconds
    && state.totalStarts < e.maxTaskStarts && state.runningTasks < e.maxConcurrentTasks
    && state.reservedMicroUsd >= estimate.reservedMicroUsd;
}

export function reserveMonthly(current: number, requested: number,
  cap = DEFAULT_MONTHLY_EXECUTION_CAP_MICRO_USD): number {
  monthlyExecutionCap(cap);
  integer(current, 0, cap, 'current reservation');
  integer(requested, 1, 1_000_000, 'experiment reservation');
  if (current + requested > cap) throw new Error('monthly admission refused');
  return current + requested; // no cancellation refund; production requires atomic transaction.
}
