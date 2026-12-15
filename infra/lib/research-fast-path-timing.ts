/** Preparation review is untimed. An executable service window is derived
 * only after a fresh apply preflight; this does not rewrite a deployed
 * workflow, capsule, grant, rate or IAM policy. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

export interface ResearchFastPathPreparationReview {
  schema: 'research-fast-path-preparation.1';
  campaignId: string;
  configurationHash: string;
  sourceInventoryHash: string;
  protocolHash: string;
  workflowDefinitionHash: string;
  maximumReservationMicroUsd: number;
  maximumWindowSeconds: number;
  minimumAdmissionRemainingSeconds: number;
  reviewedRuntimeSeconds: number;
  reviewedDrainSeconds: number;
}
export interface ResearchFastPathApplyEvidence {
  preflightObservedAt: number;
  preflightEvidenceHash: string;
  rateExpiry: number;
  rateEvidenceHash: string;
  iamDateLessThan: string;
}
const hash = /^sha256:[a-f0-9]{64}$/;
const integer = (value: number) => Number.isSafeInteger(value) && value >= 0;

export function inspectResearchFastPathPreparationReview(review: ResearchFastPathPreparationReview) {
  assert.deepEqual(Object.keys(review).sort(), [
    'schema', 'campaignId', 'configurationHash', 'sourceInventoryHash', 'protocolHash',
    'workflowDefinitionHash', 'maximumReservationMicroUsd', 'maximumWindowSeconds',
    'minimumAdmissionRemainingSeconds', 'reviewedRuntimeSeconds', 'reviewedDrainSeconds',
  ].sort(), 'preparation review has unknown/missing fields');
  assert.equal(review.schema, 'research-fast-path-preparation.1');
  assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(review.campaignId));
  for (const value of [review.configurationHash, review.sourceInventoryHash,
    review.protocolHash, review.workflowDefinitionHash]) assert.match(value, hash);
  assert(integer(review.maximumReservationMicroUsd) && review.maximumReservationMicroUsd > 0);
  assert(integer(review.maximumWindowSeconds) && review.maximumWindowSeconds <= 57600);
  assert(integer(review.minimumAdmissionRemainingSeconds) && review.minimumAdmissionRemainingSeconds >= 7200);
  assert(integer(review.reviewedRuntimeSeconds) && review.reviewedRuntimeSeconds > 0);
  assert(integer(review.reviewedDrainSeconds) && review.reviewedDrainSeconds > 0);
  assert(review.reviewedRuntimeSeconds + review.reviewedDrainSeconds <= review.maximumWindowSeconds,
    'reviewed runtime and drain exceed maximum window');
  return {review: structuredClone(review), reviewHash: contentHash(Buffer.from(JSON.stringify(review)))};
}

export function materializeResearchFastPathApplyWindow(
  review: ResearchFastPathPreparationReview, reviewedHash: string,
  evidence: ResearchFastPathApplyEvidence, now: number, requestedWindowSeconds: number,
) {
  const checked = inspectResearchFastPathPreparationReview(review);
  assert.equal(checked.reviewHash, reviewedHash, 'preparation review changed');
  assert(integer(now) && integer(requestedWindowSeconds));
  assert(integer(evidence.preflightObservedAt) && now >= evidence.preflightObservedAt &&
    now - evidence.preflightObservedAt <= 300, 'apply preflight is not fresh');
  assert.match(evidence.preflightEvidenceHash, hash);
  assert.match(evidence.rateEvidenceHash, hash);
  assert(requestedWindowSeconds <= review.maximumWindowSeconds, 'window exceeds reviewed maximum');
  assert(requestedWindowSeconds >= review.minimumAdmissionRemainingSeconds,
    'insufficient admission window');
  assert(requestedWindowSeconds >= review.reviewedRuntimeSeconds + review.reviewedDrainSeconds,
    'insufficient runtime and drain');
  const deadline = now + requestedWindowSeconds;
  assert(integer(deadline));
  assert(integer(evidence.rateExpiry) && evidence.rateExpiry >= deadline &&
    evidence.rateExpiry - deadline <= 3600, 'rate evidence does not cover service window');
  assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(evidence.iamDateLessThan));
  const iamExpiry = Date.parse(evidence.iamDateLessThan) / 1000;
  assert(integer(iamExpiry) && iamExpiry >= deadline, 'IAM date condition does not cover service window');
  return {schema: 'research-fast-path-apply-window.1' as const,
    preparationReviewHash: reviewedHash, campaignId: review.campaignId,
    sourceInventoryHash: review.sourceInventoryHash, protocolHash: review.protocolHash,
    unchangedWorkflowDefinitionHash: review.workflowDefinitionHash,
    unchangedMaximumReservationMicroUsd: review.maximumReservationMicroUsd,
    preflightObservedAt: evidence.preflightObservedAt,
    preflightEvidenceHash: evidence.preflightEvidenceHash,
    rateEvidenceHash: evidence.rateEvidenceHash, rateExpiry: evidence.rateExpiry,
    iamDateLessThan: evidence.iamDateLessThan,
    issuedAt: now, deadline, requestedWindowSeconds};
}
