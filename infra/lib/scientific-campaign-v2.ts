import { contentHash } from './cloud-worker-contract.js';
import { estimateEnvelope, RateSnapshot } from './execution-envelope.js';
import { requireScientificPilotTimingV2, type ScientificPilotTimingBindingV2 } from './scientific-pilot-timing-v2.js';
import { scientificStagesV2, ScientificStageV2 } from './scientific-work-contract-v2.js';

export interface CampaignEnvelopeV2 {
  version: '14B.campaign.2';
  region: 'us-east-1'; environment: 'dev';
  maxTaskStarts: 8; maxConcurrentTasks: 2; maxExecutionStarts: 3;
  vcpu: 1; memoryGiB: 2;
  stages: Record<ScientificStageV2, { imageDigest: string; taskDeadlineSeconds: number }>;
  stopGraceSeconds: number; overheadMicroUsd: number; maximumMicroUsd: number;
  pilotTiming?: ScientificPilotTimingBindingV2;
}
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hash = /^sha256:[a-f0-9]{64}$/;
const taskArn = /^arn:aws:ecs:us-east-1:\d{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/;
function integer(value: number, min: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('invalid campaign integer');
}
export function estimateCampaignV2(e: CampaignEnvelopeV2, rates: RateSnapshot, now: number) {
  if (e.version !== '14B.campaign.2' || e.region !== 'us-east-1' || e.environment !== 'dev'
    || e.maxTaskStarts !== 8 || e.maxConcurrentTasks !== 2 || e.maxExecutionStarts !== 3
    || e.vcpu !== 1 || e.memoryGiB !== 2 || !e.stages
    || Object.keys(e.stages).length !== 6 || scientificStagesV2.some(s => !Object.hasOwn(e.stages, s)))
    throw new Error('unapproved v2 campaign bounds');
  const pilot = e.pilotTiming === undefined ? undefined : requireScientificPilotTimingV2(e.pilotTiming);
  let longest = 0;
  for (const stage of scientificStagesV2) {
    const entry = e.stages[stage];
    if (!entry || typeof entry.imageDigest !== 'string' || !hash.test(entry.imageDigest)) throw new Error('invalid stage image');
    if (pilot && stage === 'execution') {
      if (entry.taskDeadlineSeconds !== pilot.workerSeconds) throw new Error('invalid pilot execution window');
    } else {
      integer(entry.taskDeadlineSeconds, 1, 600);
      longest = Math.max(longest, entry.taskDeadlineSeconds);
    }
  }
  if (pilot) integer(e.stopGraceSeconds, 1, 30);
  // First price eight starts at the longest short-stage bound. The same
  // estimator validates the rate snapshot, resources, overhead and cap.
  const estimate = estimateEnvelope({ version: '14A.1', region: e.region, environment: e.environment,
    imageDigest: e.stages.generation.imageDigest, maxTaskStarts: 8, maxConcurrentTasks: 2,
    taskDeadlineSeconds: longest, stopGraceSeconds: e.stopGraceSeconds, vcpu: e.vcpu, memoryGiB: e.memoryGiB,
    overheadMicroUsd: e.overheadMicroUsd, maximumMicroUsd: e.maximumMicroUsd }, rates, now);
  const identity = [e.version, estimate.envelopeHash, 3,
    scientificStagesV2.map(s => [s, e.stages[s].imageDigest, e.stages[s].taskDeadlineSeconds])];
  let maximumBillableSecondsPerAttempt = estimate.billableSecondsPerStart;
  let reservedMicroUsd = estimate.reservedMicroUsd;
  if (pilot) {
    maximumBillableSecondsPerAttempt = pilot.workerSeconds + 60 + e.stopGraceSeconds;
    const perSecond = e.vcpu * rates.cpuMicroUsdPerSecond
      + e.memoryGiB * rates.memoryMicroUsdPerGiBSecond + rates.ipv4MicroUsdPerSecond;
    // At most three starts are of the long execution class, even after faults.
    reservedMicroUsd += e.maxExecutionStarts * (maximumBillableSecondsPerAttempt - estimate.billableSecondsPerStart) * perSecond;
    if (!Number.isSafeInteger(reservedMicroUsd) || reservedMicroUsd > e.maximumMicroUsd)
      throw new Error('estimate exceeds dev cap');
    identity.push(pilot.hash);
    if (e.pilotTiming?.version === '14B.pilot-timing.3') identity.push(e.pilotTiming.version);
  }
  return Object.freeze({ reservedMicroUsd, maximumBillableSecondsPerAttempt,
    envelopeHash: contentHash(Buffer.from(JSON.stringify(identity))) });
}

export interface CampaignAttemptV2 {
  id: string; stage: ScientificStageV2; taskArn: string | null; stopped: boolean;
}
export interface CampaignStateV2 {
  version: '14B.campaign-ledger.2'; campaignId: string; envelopeHash: string;
  reservedMicroUsd: number; deadline: number; cancelled: boolean;
  attempts: readonly CampaignAttemptV2[];
}
function validate(state: CampaignStateV2): void {
  if (state.version !== '14B.campaign-ledger.2' || typeof state.campaignId !== 'string' || !id.test(state.campaignId)
    || typeof state.envelopeHash !== 'string' || !hash.test(state.envelopeHash)
    || typeof state.cancelled !== 'boolean' || !Array.isArray(state.attempts)) throw new Error('invalid campaign state');
  integer(state.reservedMicroUsd, 1, 1_000_000); integer(state.deadline, 1, Number.MAX_SAFE_INTEGER);
  const ids = new Set<string>(), arns = new Set<string>();
  for (const a of state.attempts) {
    if (!a || typeof a.id !== 'string' || !id.test(a.id) || ids.has(a.id) || !scientificStagesV2.includes(a.stage)
      || typeof a.stopped !== 'boolean' || (a.taskArn !== null && (typeof a.taskArn !== 'string' || !taskArn.test(a.taskArn) || arns.has(a.taskArn)))
      || (a.stopped && !a.taskArn)) throw new Error('invalid campaign attempt');
    ids.add(a.id); if (a.taskArn) arns.add(a.taskArn);
  }
  if (state.attempts.length > 8 || state.attempts.filter(a => !a.stopped).length > 2
    || state.attempts.filter(a => a.stage === 'execution').length > 3) throw new Error('campaign bounds exceeded');
}
function freeze(state: CampaignStateV2): CampaignStateV2 {
  validate(state);
  return Object.freeze({ ...state, attempts: Object.freeze(state.attempts.map(a => Object.freeze({ ...a }))) });
}
export function createCampaignV2(campaignId: string, e: CampaignEnvelopeV2, rates: RateSnapshot, now: number, deadline: number): CampaignStateV2 {
  const estimate = estimateCampaignV2(e, rates, now);
  integer(deadline, now + 1, Number.MAX_SAFE_INTEGER);
  if (e.pilotTiming !== undefined &&
    deadline - now < requireScientificPilotTimingV2(e.pilotTiming, campaignId).parentSeconds)
    throw new Error('campaign cannot contain reviewed pilot parent');
  return freeze({ version: '14B.campaign-ledger.2', campaignId, envelopeHash: estimate.envelopeHash,
    reservedMicroUsd: estimate.reservedMicroUsd, deadline, cancelled: false, attempts: [] });
}
export function reserveCampaignAttemptV2(state: CampaignStateV2, e: CampaignEnvelopeV2, rates: RateSnapshot,
  now: number, attemptId: string, stage: ScientificStageV2): { state: CampaignStateV2; created: boolean } {
  validate(state);
  const estimate = estimateCampaignV2(e, rates, now);
  if (estimate.envelopeHash !== state.envelopeHash || estimate.reservedMicroUsd !== state.reservedMicroUsd
    || typeof attemptId !== 'string' || !id.test(attemptId) || !scientificStagesV2.includes(stage)) throw new Error('campaign binding mismatch');
  if (state.cancelled || now + e.stages[stage].taskDeadlineSeconds + 60 + e.stopGraceSeconds > state.deadline)
    throw new Error('campaign cancelled or deadline exceeded');
  const existing = state.attempts.find(a => a.id === attemptId);
  if (existing) {
    if (existing.stage !== stage) throw new Error('attempt identity reused across stages');
    return { state: freeze(state), created: false }; // NOT authority to retry RunTask.
  }
  return { state: freeze({ ...state, attempts: [...state.attempts, { id: attemptId, stage, taskArn: null, stopped: false }] }), created: true };
}
export function attachCampaignTaskV2(state: CampaignStateV2, attemptId: string, arn: string): CampaignStateV2 {
  validate(state);
  const attempt = state.attempts.find(a => a.id === attemptId);
  if (!attempt || typeof arn !== 'string' || !taskArn.test(arn) || (attempt.taskArn !== null && attempt.taskArn !== arn)) throw new Error('task attachment conflict');
  // Attachment remains possible after cancel for reconciliation, never launch.
  return freeze({ ...state, attempts: state.attempts.map(a => a.id === attemptId ? { ...a, taskArn: arn } : a) });
}
export function releaseStoppedCampaignTaskV2(state: CampaignStateV2, attemptId: string,
  observation: { taskArn: string; lastStatus: 'STOPPED' }): CampaignStateV2 {
  validate(state);
  const attempt = state.attempts.find(a => a.id === attemptId);
  if (!attempt || !attempt.taskArn || observation.lastStatus !== 'STOPPED' || observation.taskArn !== attempt.taskArn)
    throw new Error('matched STOPPED observation required');
  return freeze({ ...state, attempts: state.attempts.map(a => a.id === attemptId ? { ...a, stopped: true } : a) });
}
export function cancelCampaignV2(state: CampaignStateV2): CampaignStateV2 { validate(state); return freeze({ ...state, cancelled: true }); }

// These reducers are NOT a durable admission/launch authority. A host must bind
// trusted task observations and atomically CAS the whole state plus monthly
// reservation before I/O. Never infer launch permission from replayed attempts.
