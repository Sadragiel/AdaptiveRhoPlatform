import assert from 'node:assert/strict';
import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';
import { DeliveryRunJournal, DeliveryRunRecord } from './delivery-run-record.js';
export interface DeliveryLaunchEvidence {
  observedAt: number; identityUnused: boolean; helperVerified: boolean;
  globalActive: number; queueIdle: boolean; alarmsHealthy: boolean; watchdogAt: number;
  monthlyReservedMicroUsd: number; actualMicroUsd: number; forecastMicroUsd: number;
  budgetLimitMicroUsd: number; rateValidUntil: number;
}
export interface DeliverySubmissionApproval {
  planHash: string; packetHash: string; maximumReservedMicroUsd: number;
  maximumMonthlySpendMicroUsd: number; expiresAt: number;
}
/** One-shot orchestration. Explicit approval/evidence are inputs, not environment
 * defaults. The AWS adapter must derive evidence from fresh reads. This function
 * never retries a failed preflight, persistent intent or submission call.
 */
export async function submitDeliveryOnce(plan: DeliveryProbePlan, packetHash: string, reservation: number,
  journal: DeliveryRunJournal, approval: DeliverySubmissionApproval,
  preflight: () => Promise<DeliveryLaunchEvidence>, submit: (record: DeliveryRunRecord) => Promise<void>,
  clock: () => number): Promise<DeliveryRunRecord> {
  const now = clock();
  assert.equal(approval.planHash, probePlanHash(plan)); assert.equal(approval.packetHash, packetHash);
  assert.match(packetHash, /^sha256:[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(reservation) && reservation > 0 && reservation <= 1000000);
  assert.ok(Number.isSafeInteger(approval.maximumReservedMicroUsd)
    && approval.maximumReservedMicroUsd >= reservation && approval.maximumReservedMicroUsd <= 1000000);
  assert.ok(Number.isSafeInteger(approval.maximumMonthlySpendMicroUsd)
    && approval.maximumMonthlySpendMicroUsd > 0 && approval.maximumMonthlySpendMicroUsd <= 20000000);
  const freshApproval = (t: number) => {
    assert.ok(Number.isSafeInteger(t) && t > 0 && Number.isSafeInteger(approval.expiresAt)
      && t < approval.expiresAt && approval.expiresAt <= plan.expiresAt
      && plan.expiresAt - t <= 3600 && t + 900 <= plan.expiresAt, 'launch window expired');
  };
  freshApproval(now);
  const gate = await preflight(), checkedAt = clock(); freshApproval(checkedAt);
  const freshEvidence = (t: number) => {
    assert.ok(Number.isSafeInteger(gate.observedAt) && gate.observedAt <= t && t-gate.observedAt <= 30, 'stale launch evidence');
    assert.ok(Number.isSafeInteger(gate.watchdogAt) && gate.watchdogAt <= t && t-gate.watchdogAt <= 90, 'watchdog not fresh');
    assert.ok(Number.isSafeInteger(gate.rateValidUntil) && gate.rateValidUntil >= t+900, 'price snapshot expires too early');
  };
  freshEvidence(checkedAt);
  assert.equal(gate.identityUnused,true);assert.equal(gate.helperVerified,true);assert.equal(gate.globalActive,0);
  assert.equal(gate.queueIdle,true);assert.equal(gate.alarmsHealthy,true);
  assert.equal(gate.budgetLimitMicroUsd,20000000);
  for(const v of [gate.actualMicroUsd,gate.forecastMicroUsd,gate.monthlyReservedMicroUsd])
    assert.ok(Number.isSafeInteger(v)&&v>=0);
  assert.ok(gate.monthlyReservedMicroUsd+reservation<=4000000,'internal execution reserve cap');
  // Budget data is delayed; use conservative headroom, not a claim of a hard AWS cap.
  assert.ok(Math.max(gate.actualMicroUsd,gate.forecastMicroUsd)+reservation<=approval.maximumMonthlySpendMicroUsd,
    'insufficient approved monthly headroom');
  const record=await journal.createBeforeSubmission(checkedAt,gate.monthlyReservedMicroUsd);
  assert.equal(record.plan_hash,approval.planHash);assert.equal(record.packet_sha256,packetHash);
  assert.equal(record.reserved_micro_usd,reservation);assert.equal(record.experiment_id,plan.experimentId);
  const beforeSubmit=clock();freshApproval(beforeSubmit);freshEvidence(beforeSubmit);
  assert.ok(beforeSubmit-checkedAt<=5,'run intent write too slow');
  await submit(record); // Uncertainty preserves intent and escapes; never resubmit.
  return record;
}
