import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';
import { CampaignEnvelopeV2, createCampaignV2, estimateCampaignV2, reserveCampaignAttemptV2,
  attachCampaignTaskV2, releaseStoppedCampaignTaskV2, cancelCampaignV2 } from '../lib/scientific-campaign-v2.js';
const image = `sha256:${'a'.repeat(64)}`;
const envelope: CampaignEnvelopeV2 = { version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
  maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2,
  stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: image, taskDeadlineSeconds: 60 }])) as CampaignEnvelopeV2['stages'],
  stopGraceSeconds: 60, overheadMicroUsd: 1000, maximumMicroUsd: 1_000_000 };
// Synthetic integer rate bounds for tests only; never a current AWS quote.
const rates = { id: 'synthetic', validUntilEpochSeconds: 10000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
const arn = (n: number) => `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${n.toString(16).padStart(32, '0')}`;
const fresh = () => createCampaignV2('fixture', envelope, rates, 1, 9000);
test('all eight starts charged once across six classes; STOPPED never refunds starts or money', () => {
  let state = fresh(); const reserved = state.reservedMicroUsd;
  const stages = [...scientificStagesV2.slice(0, 4), 'execution', 'execution', 'execution', 'reduction'] as const;
  for (const [n, stage] of stages.entries()) {
    state = reserveCampaignAttemptV2(state, envelope, rates, 2, `attempt-${n}`, stage).state;
    const replay = reserveCampaignAttemptV2(state, envelope, rates, 2, `attempt-${n}`, stage);
    assert.equal(replay.created, false); assert.deepEqual(replay.state, state);
    state = attachCampaignTaskV2(state, `attempt-${n}`, arn(n));
    state = releaseStoppedCampaignTaskV2(state, `attempt-${n}`, { taskArn: arn(n), lastStatus: 'STOPPED' });
    assert.equal(state.reservedMicroUsd, reserved);
  }
  assert.equal(state.attempts.length, 8);
  assert.throws(() => reserveCampaignAttemptV2(state, envelope, rates, 2, 'ninth', 'generation'));
});
test('unknown task responses occupy capacity; two concurrent and three execution are hard limits', () => {
  let state = fresh();
  for (let i = 0; i < 2; i++) state = reserveCampaignAttemptV2(state, envelope, rates, 2, `a${i}`, 'execution').state;
  assert.throws(() => reserveCampaignAttemptV2(state, envelope, rates, 2, 'third', 'training'));
  assert.throws(() => releaseStoppedCampaignTaskV2(state, 'a0', { taskArn: arn(0), lastStatus: 'STOPPED' }));
  for (let i = 0; i < 2; i++) { state = attachCampaignTaskV2(state, `a${i}`, arn(i)); state = releaseStoppedCampaignTaskV2(state, `a${i}`, { taskArn: arn(i), lastStatus: 'STOPPED' }); }
  state = reserveCampaignAttemptV2(state, envelope, rates, 2, 'replacement', 'execution').state;
  assert.throws(() => reserveCampaignAttemptV2(state, envelope, rates, 2, 'fourth-execution', 'execution'));
});
test('cancel/deadline/binding drift refuse admission; reconciliation cannot reset cancellation', () => {
  let state = reserveCampaignAttemptV2(fresh(), envelope, rates, 2, 'a', 'generation').state;
  state = cancelCampaignV2(state);
  assert.throws(() => reserveCampaignAttemptV2(state, envelope, rates, 2, 'b', 'training'));
  state = attachCampaignTaskV2(state, 'a', arn(1));
  state = releaseStoppedCampaignTaskV2(state, 'a', { taskArn: arn(1), lastStatus: 'STOPPED' });
  assert.equal(state.cancelled, true);
  assert.throws(() => reserveCampaignAttemptV2(fresh(), envelope, rates, 8999, 'a', 'generation'));
  assert.throws(() => reserveCampaignAttemptV2(fresh(), envelope, { ...rates, id: 'changed' }, 2, 'a', 'generation'));
});
test('cost covers eight longest-stage attempts and preserves caps; every stage image bound', () => {
  assert.equal(estimateCampaignV2(envelope, rates, 1).reservedMicroUsd, 8 * 180 * 4 + 1000);
  const changed = structuredClone(envelope); changed.stages.training.imageDigest = `sha256:${'b'.repeat(64)}`;
  assert.notEqual(estimateCampaignV2(changed, rates, 1).envelopeHash, estimateCampaignV2(envelope, rates, 1).envelopeHash);
  for (const overrides of [{ maxTaskStarts: 9 }, { maxConcurrentTasks: 3 }, { maxExecutionStarts: 4 }, { memoryGiB: 4 }, { maximumMicroUsd: 1_000_001 }])
    assert.throws(() => estimateCampaignV2({ ...envelope, ...overrides } as CampaignEnvelopeV2, rates, 1));
  assert.throws(() => estimateCampaignV2(envelope, { ...rates, validUntilEpochSeconds: 1 }, 1));
});
test('corrupt states, reused identities and mismatched STOPPED observations fail closed', () => {
  let state = reserveCampaignAttemptV2(fresh(), envelope, rates, 2, 'a', 'training').state;
  assert.throws(() => reserveCampaignAttemptV2(state, envelope, rates, 2, 'a', 'execution'));
  state = attachCampaignTaskV2(state, 'a', arn(1));
  assert.throws(() => attachCampaignTaskV2(state, 'a', arn(2)));
  assert.throws(() => releaseStoppedCampaignTaskV2(state, 'a', { taskArn: arn(2), lastStatus: 'STOPPED' }));
  assert.throws(() => cancelCampaignV2({ ...state, attempts: [...state.attempts, ...state.attempts] }));
  assert.ok(Object.isFrozen(state.attempts[0]));
});
