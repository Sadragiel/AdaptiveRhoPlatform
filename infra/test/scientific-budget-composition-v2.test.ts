import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewScientificBudgetCompositionV2 } from '../lib/scientific-budget-composition-v2.js';
import { launchFixtureV2 } from './scientific-launch-fixture-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';

export function budgetReviewFixture() {
  const launch = launchFixtureV2().grant;
  launch.observerPlan.rateId = launch.rateId;
  launch.otherServicesMicroUsd = 450000;
  return {
    now: 100,
    launch,
    observerAvailableMicroUsd: 200000, remainingServicesMicroUsd: 650000,
    rates: { id: launch.rateId, validUntilEpochSeconds: launch.rateExpiry,
      cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 },
    envelope: { version: '14B.campaign.2' as const, region: 'us-east-1' as const, environment: 'dev' as const,
      maxTaskStarts: 8 as const, maxConcurrentTasks: 2 as const, maxExecutionStarts: 3 as const,
      vcpu: 1 as const, memoryGiB: 2 as const, stopGraceSeconds: 30, overheadMicroUsd: 900000, maximumMicroUsd: 1000000,
      stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: 'sha256:' + 'a'.repeat(64), taskDeadlineSeconds: 420 }])) as any },
    validator: { functionArn: launch.controllerArn.replace('controller', 'validator'),
      codeHash: 'sha256:' + 'b'.repeat(64), scopeHash: 'sha256:' + 'c'.repeat(64), memoryMiB: 2048 as const,
      timeoutSeconds: 60, billedInitAllowanceSeconds: 30, rateId: launch.rateId, rateValidUntil: launch.rateExpiry,
      microUsdPerGiBSecond: launch.microUsdPerGiBSecond, microUsdPerRequest: launch.microUsdPerRequest,
      otherOverheadMicroUsd: 850000,
      finalizer: { functionArn: launch.controllerArn.replace('controller', 'finalizer').replace(/:1$/, ':2'),
        memoryMiB: 512 as const, timeoutSeconds: 120, billedInitAllowanceSeconds: 30, maxInvocations: 12 as const,
        workerWindowSeconds: 510, dispatchSlackSeconds: 30, validationAndCommitMarginSeconds: 30 } },
  };
}

test('proposed reserves compose without double counting; never imply funding or invoice guarantee', () => {
  const result = reviewScientificBudgetCompositionV2(budgetReviewFixture());
  assert.equal(result.campaignReservedMicroUsd, 973440);
  assert.equal(result.workerReservedMicroUsd, 73440);
  assert.equal(result.validatorAndFinalizerMicroUsd, 39618);
  assert.equal(result.observerMicroUsd, 154434);
  assert.equal(result.controllerAndLaunchMicroUsd, 139555);
  assert.equal(result.overheadHeadroomMicroUsd, 10382);
  assert.equal(result.remainingServicesHeadroomMicroUsd, 60445);
  assert.equal(result.capHeadroomMicroUsd, 26560);
  assert.equal(result.finalizerStageAllowanceSeconds, 690);
  assert.equal(result.smokeStageAllowanceSeconds, 780);
  assert.equal(result.fundingAuthorized, false);
  assert.equal(result.invoiceCeilingGuaranteed, false);
  assert.equal(result.requestVolumeAuditComplete, false);
});

test('old remaining-services allocation cannot pay controller alone', () => {
  const f = budgetReviewFixture(); f.remainingServicesMicroUsd = 100000;
  f.validator.otherOverheadMicroUsd = 300000; f.launch.otherServicesMicroUsd = 1;
  assert.throws(() => reviewScientificBudgetCompositionV2(f), /exceed allocation/);
});

test('double allocations and whole-campaign overspend are rejected', () => {
  const f = budgetReviewFixture(); f.validator.otherOverheadMicroUsd++;
  assert.throws(() => reviewScientificBudgetCompositionV2(f), /not disjoint/);
  const g = budgetReviewFixture(); g.envelope.overheadMicroUsd = 950000;
  assert.throws(() => reviewScientificBudgetCompositionV2(g), /exceeds dev cap/);
});

test('timing, account, and cross-component rate drift are rejected', () => {
  const f = budgetReviewFixture(); f.validator.finalizer.workerWindowSeconds = 509;
  assert.throws(() => reviewScientificBudgetCompositionV2(f), /understates/);
  const g = budgetReviewFixture(); g.validator.rateId += '-changed';
  assert.throws(() => reviewScientificBudgetCompositionV2(g), /inconsistent/);
  const h = budgetReviewFixture(); h.launch.deadline = h.launch.rateExpiry + 1;
  assert.throws(() => reviewScientificBudgetCompositionV2(h), /rate window/);
  const i = budgetReviewFixture(); i.validator.functionArn = i.validator.functionArn.replace('000000000000', '111111111111');
  assert.throws(() => reviewScientificBudgetCompositionV2(i), /inconsistent/);
});
