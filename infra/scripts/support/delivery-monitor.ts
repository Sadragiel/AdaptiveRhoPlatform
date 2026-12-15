import { contentHash } from '../../lib/cloud-worker-contract.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export interface DeliverySnapshot {
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'ABORTED';
  deadline: number; starts: number; active: number; globalActive: number;
  allTasksStopped: boolean; artifactVerified: boolean; reservationUnchanged: boolean;
  probePlanHash?: string; receipts: string[]; observedHashes: string[];
  invocationIntentExists: boolean;
}
export interface DeliveryMonitorPorts {
  snapshot(): Promise<DeliverySnapshot>;
  // Adapter must persist no-overwrite intent BEFORE network call (invokeDeliveryOnce).
  invoke(): Promise<void>;
  cleanup(): Promise<void>;
  sleep(): Promise<void>;
}
export type DeliveryOutcome = 'passed' | 'failed' | 'inconclusive';
export function deliveryEvidence(s: DeliverySnapshot, expectedPlanHash: string): boolean {
  if (s.probePlanHash !== expectedPlanHash || s.receipts.length !== 3
    || new Set(s.receipts).size !== 3 || s.receipts.some(id => !uuid.test(id))) return false;
  const observed = new Set(s.observedHashes);
  return s.receipts.every(id => observed.has(contentHash(Buffer.from(id))));
}
/** No submission or token access. Resume cannot invoke, even if no intent exists.
 * Adapter MUST validate AWS resource/experiment identity and artifact hashes.
 * Cleanup requires explicit authority and an independently scoped task adapter.
 */
export async function monitorDelivery(p: DeliveryMonitorPorts, clock: () => number,
  options: { expectedPlanHash: string; resume: boolean; cleanupApproved: boolean }): Promise<DeliveryOutcome> {
  if (!/^sha256:[a-f0-9]{64}$/.test(options.expectedPlanHash)) throw new Error('invalid expected probe hash');
  let invoked = options.resume, cleaned = false;
  for (let poll = 0; poll < 220; poll++) {
    const s = await p.snapshot(), now = clock();
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(s.deadline)
      || !Number.isSafeInteger(s.starts) || s.starts < 0 || s.starts > 2
      || !Number.isSafeInteger(s.active) || s.active < 0 || s.active > s.starts
      || !Number.isSafeInteger(s.globalActive) || s.globalActive < s.active
      || !s.reservationUnchanged) throw new Error('delivery safety invariant violated');
    if (s.invocationIntentExists) invoked = true;
    const closed = s.active === 0 && s.globalActive === 0 && s.allTasksStopped;
    if (s.status === 'SUCCEEDED' && closed && s.starts === 2 && s.artifactVerified
      && deliveryEvidence(s, options.expectedPlanHash)) return 'passed';
    if (['FAILED', 'TIMED_OUT', 'ABORTED'].includes(s.status) && closed) return 'failed';
    if (now > s.deadline + 180) {
      if (closed && s.status !== 'RUNNING') return 'inconclusive';
      throw new Error('closure unconfirmed; read-only reconciliation required');
    }
    if (now >= s.deadline || ['FAILED', 'TIMED_OUT', 'ABORTED'].includes(s.status)) {
      if (!closed && !cleaned) {
        if (!options.cleanupApproved) throw new Error('scoped cleanup approval required');
        cleaned = true; await p.cleanup();
      }
    } else if (!invoked && s.status === 'RUNNING' && s.starts >= 1) {
      invoked = true;
      await p.invoke(); // Includes durable intent; uncertainty escapes, never retry.
    }
    await p.sleep();
  }
  throw new Error('delivery monitor bound reached; never resubmit');
}

/** Parse ONLY allowlisted coordinator delivery receipts, not arbitrary log data. */
export function successfulDeliveryHashes(lines: readonly string[]): string[] {
  const found = new Set<string>();
  for (const line of lines) {
    // Lambda TEXT console output prepends timestamp, request UUID and INFO.
    // Never search for an arbitrary embedded JSON substring in unrelated logs.
    const prefix = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\s+[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\s+INFO\s+/;
    const body = line.replace(prefix, '').trim();
    let value: any; try { value = JSON.parse(body); } catch { continue; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (Object.keys(value).sort().join(',') !== 'event,message_id_sha256,outcome,receive_count,schema_version'
      || value.event !== 'coordinator_delivery' || value.schema_version !== '1.0.0'
      || !/^sha256:[a-f0-9]{64}$/.test(value.message_id_sha256)
      || !['pending', 'complete'].includes(value.outcome)
      || !Number.isSafeInteger(value.receive_count) || value.receive_count < 1 || value.receive_count > 999999) continue;
    found.add(value.message_id_sha256);
  }
  return [...found].sort();
}

export interface DeliveryLogPage { events?: { message?: string; timestamp?: number }[]; nextToken?: string }
export async function collectDeliveryReceipts(read: (request: {
  logGroupName: string; startTime: number; endTime: number; filterPattern: string; limit: number; nextToken?: string
}) => Promise<DeliveryLogPage>, startTime: number, endTime: number): Promise<string[]> {
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) || startTime < 0
    || endTime <= startTime || endTime - startTime > 1200000) throw new Error('invalid delivery log window');
  let nextToken: string | undefined;
  const tokens = new Set<string>(), hashes = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const result = await read({ logGroupName: '/adaptive-rho/dev/execution-coordinator', startTime, endTime,
      filterPattern: 'coordinator_delivery', limit: 1000, nextToken });
    if ((result.events?.length ?? 0) > 1000) throw new Error('oversized delivery log page');
    for (const event of result.events ?? []) {
      if (!Number.isSafeInteger(event.timestamp) || event.timestamp! < startTime || event.timestamp! >= endTime
        || typeof event.message !== 'string' || Buffer.byteLength(event.message) > 4096) continue;
      for (const hash of successfulDeliveryHashes([event.message])) hashes.add(hash);
    }
    nextToken = result.nextToken;
    if (!nextToken) return [...hashes].sort();
    if (tokens.has(nextToken)) throw new Error('delivery log pagination did not advance');
    tokens.add(nextToken);
  }
  throw new Error('delivery log pagination bound reached; evidence incomplete');
}
