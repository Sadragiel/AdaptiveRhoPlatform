import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectResearchFastPathPreparationReview, materializeResearchFastPathApplyWindow,
  type ResearchFastPathPreparationReview} from '../lib/research-fast-path-timing.js';

const h = (value: string) => `sha256:${value.repeat(64)}`;
const review: ResearchFastPathPreparationReview = {
  schema: 'research-fast-path-preparation.1', campaignId: 'v2-adaptive-e2e-20261009125600',
  configurationHash: h('a'), sourceInventoryHash: h('b'), protocolHash: h('c'),
  workflowDefinitionHash: h('d'), maximumReservationMicroUsd: 999440,
  maximumWindowSeconds: 57600, minimumAdmissionRemainingSeconds: 7200,
  reviewedRuntimeSeconds: 7200, reviewedDrainSeconds: 1800,
};
const now = 1_800_000_000;
const evidence = {preflightObservedAt: now - 30, preflightEvidenceHash: h('e'),
  rateExpiry: now + 57600 + 300, rateEvidenceHash: h('f'),
  iamDateLessThan: new Date((now + 57600 + 600) * 1000).toISOString().replace('.000Z', 'Z')};

test('untimed preparation waits; fresh apply materializes finite window without changing cost or workflow', () => {
  const {reviewHash} = inspectResearchFastPathPreparationReview(review);
  const result = materializeResearchFastPathApplyWindow(review, reviewHash, evidence, now, 57600);
  assert.equal(result.deadline, now + 57600);
  assert.equal(result.unchangedMaximumReservationMicroUsd, 999440);
  assert.equal(result.unchangedWorkflowDefinitionHash, review.workflowDefinitionHash);
  assert.equal(result.campaignId, review.campaignId);
});

for (const issue of ['changed approval', 'stale preflight', 'short window', 'rate expiry', 'IAM expiry', 'inflated runtime']) {
  test(`apply window rejects ${issue}`, () => {
    const candidate = structuredClone(review), fresh = structuredClone(evidence);
    const reviewedHash = inspectResearchFastPathPreparationReview(review).reviewHash;
    let window = 57600;
    if (issue === 'changed approval') candidate.maximumReservationMicroUsd++;
    if (issue === 'stale preflight') fresh.preflightObservedAt = now - 301;
    if (issue === 'short window') window = 8000;
    if (issue === 'rate expiry') fresh.rateExpiry = now + 1000;
    if (issue === 'IAM expiry') fresh.iamDateLessThan = new Date((now + 1000) * 1000).toISOString().replace('.000Z', 'Z');
    if (issue === 'inflated runtime') candidate.reviewedRuntimeSeconds = 58000;
    assert.throws(() => materializeResearchFastPathApplyWindow(candidate, reviewedHash, fresh, now, window));
  });
}
