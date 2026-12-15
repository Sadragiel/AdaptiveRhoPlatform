import assert from 'node:assert/strict';
import { contentHash } from './cloud-worker-contract.js';
import { pricePilotServiceLines, type PilotCostEnvelopeV1 } from './pilot-cost-estimate.js';
import { costMicroUsdV2, dynamoReadHalfUnitsV2 } from './scientific-request-volume-v2.js';
import { reviewScientificPilotTimingV2, type ScientificPilotTimingBindingV2, type ScientificPilotTimingInputV2 } from './scientific-pilot-timing-v2.js';
import { pilotMonitorItemBytes } from './scientific-pilot-monitor-items.js';

const sha256 = /^sha256:[a-f0-9]{64}$/;
const integer = (value: number, min = 1) => assert(Number.isSafeInteger(value) && value >= min);
const digest = (value: unknown) => contentHash(Buffer.from(JSON.stringify(value)));

type TimingBindingVersion = ScientificPilotTimingBindingV2['version'];

export function pilotTimingProfileSha256V2(input: ScientificPilotTimingInputV2, version: TimingBindingVersion = '14B.pilot-timing.2') {
  assert(version === '14B.pilot-timing.2' || version === '14B.pilot-timing.3');
  reviewScientificPilotTimingV2(input);
  const { configurationHash: _derived, ...timing } = input;
  const identity = Object.entries(timing).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return digest(version === '14B.pilot-timing.3' ? [version, identity] : identity);
}

type Quantities = Omit<PilotCostEnvelopeV1['quantities'], 'lambdaBillableSeconds' | 'lambdaMemoryMiB'> & {
  lambdaBilledGiBMilliseconds: number;
};

export interface PilotCommissioningCostInputV2 {
  timing: ScientificPilotTimingInputV2;
  timingBindingVersion?: TimingBindingVersion;
  shortWorkerSeconds: number;
  maximumMicroUsd: number;
  quantities: Quantities;
  rates: PilotCostEnvelopeV1['rates'];
  rateId: string;
  rateEvidenceSha256: string;
  serviceEvidenceSha256: string;
}

export function pilotMonitorVolumeForTimingV2(timing: ScientificPilotTimingInputV2, shortWorkerSeconds: number,
  version: TimingBindingVersion = '14B.pilot-timing.2') {
  assert(version === '14B.pilot-timing.2' || version === '14B.pilot-timing.3');
  const pilot = reviewScientificPilotTimingV2(timing);
  integer(shortWorkerSeconds);
  assert(shortWorkerSeconds <= 420, 'short stages exceed the pinned launch-plan limit');
  const checks = 3 * (pilot.workerSeconds + 2) + 5 * (shortWorkerSeconds + 2);
  const maximumCampaignGets = 8 + 2 * checks;
  const maximumBindingGets = checks, maximumClaimGets = checks;
  const maximumStrongGets = maximumCampaignGets + maximumBindingGets + maximumClaimGets;
  // Version 3 quotes the actual guarded item sizes. Version 2 retains its
  // earlier broad state allowance and exact archived cost reproducibility.
  const itemBytes = version === '14B.pilot-timing.3' ? pilotMonitorItemBytes
    : { ...pilotMonitorItemBytes, campaign: 68 * 1024 };
  const halfUnits = dynamoReadHalfUnitsV2(itemBytes.campaign, maximumCampaignGets, 'strong')
    + dynamoReadHalfUnitsV2(itemBytes.binding, maximumBindingGets, 'strong')
    + dynamoReadHalfUnitsV2(itemBytes.claim, maximumClaimGets, 'strong');
  return Object.freeze({ checks, maximumCampaignGets, maximumBindingGets, maximumClaimGets,
    maximumStrongGets, strongReadUnits: halfUnits / 2 });
}

/** Billing arithmetic on reviewed volumes. Coverage of all AWS services and
 * current financial limits comes from independent release qualification. */
export function estimatePilotCommissioningCostV2(input: PilotCommissioningCostInputV2) {
  const i = structuredClone(input), pilot = reviewScientificPilotTimingV2(i.timing);
  assert.match(i.rateId, /^[A-Za-z0-9._-]{1,128}$/);
  assert.match(i.rateEvidenceSha256, sha256);
  assert.match(i.serviceEvidenceSha256, sha256);
  integer(i.maximumMicroUsd);
  assert(i.maximumMicroUsd <= 1_000_000, 'pilot exceeds per-campaign budget');
  for (const value of Object.values(i.quantities)) integer(value);
  for (const value of Object.values(i.rates)) integer(value);
  const monitor = pilotMonitorVolumeForTimingV2(i.timing, i.shortWorkerSeconds, i.timingBindingVersion);
  assert(i.quantities.dynamoReadUnits >= monitor.strongReadUnits,
    'DynamoDB allowance does not contain the worker monitor');
  const { lambdaBilledGiBMilliseconds, ...quantities } = i.quantities;
  integer(lambdaBilledGiBMilliseconds);
  // These disjoint groups are intrinsic to the two qualified workflows.
  // Additional Lambda classes (e.g. gate, watchdog, validator or finalizer)
  // are included by the caller in its audited runtime quantities.
  assert(quantities.lambdaInvocations >= 6 * 64 + 55, 'observer/controller calls not covered');
  assert(lambdaBilledGiBMilliseconds >= (6 * 64 * 15 + 55 * 120) * 1000,
    'observer/controller duration not covered');
  const rates = i.rates;
  const maxBillableFargateSeconds = 3 * (pilot.workerSeconds + 90) + 5 * (i.shortWorkerSeconds + 90);
  const perSecond = rates.cpuMicroUsdPerSecond + 2 * rates.memoryMicroUsdPerGiBSecond + rates.ipv4MicroUsdPerSecond;
  const lines = [
    { id: 'fargate-attempts', microUsd: maxBillableFargateSeconds * perSecond },
    { id: 'lambda-duration', microUsd: costMicroUsdV2(lambdaBilledGiBMilliseconds, rates.lambdaMicroUsdPerGiBSecond) },
    ...pricePilotServiceLines({ ...quantities, lambdaBillableSeconds: 0, lambdaMemoryMiB: 0 }, rates)
      .filter(line => line.id !== 'lambda-duration'),
  ];
  for (const line of lines) integer(line.microUsd, 0);
  const reserved = lines.reduce((sum, line) => sum + line.microUsd, 0);
  integer(reserved);
  const { configurationHash: _derivedConfigurationHash, ...pricedTiming } = i.timing;
  const timingProfileSha256 = pilotTimingProfileSha256V2(i.timing,i.timingBindingVersion);
  const sourceEnvelopeSha256 = digest({ ...i, timing: pricedTiming });
  return Object.freeze({ schemaVersion: 'pilot-commissioning-cost.2' as const, campaign: pilot.campaign,
    sourceEnvelopeSha256,
    timingProfileSha256, shortWorkerSeconds: i.shortWorkerSeconds,
    rateId: i.rateId, rateEvidenceSha256: i.rateEvidenceSha256, serviceEvidenceSha256: i.serviceEvidenceSha256,
    lines: Object.freeze(lines.map(line => Object.freeze(line))), monitor, maxBillableFargateSeconds,
    pilotReserveMicroUsd: reserved, maximumMicroUsd: i.maximumMicroUsd,
    arithmeticFits: reserved <= i.maximumMicroUsd, invoiceCeilingGuaranteed: false as const,
    financialPass: false as const, launchAuthorized: false as const });
}

export function freezePilotReductionCostV2(input: PilotCommissioningCostInputV2, profileHash: string) {
  const review = estimatePilotCommissioningCostV2(input);
  assert(review.arithmeticFits, 'reviewed pilot reserve exceeds the per-campaign cap');
  assert.match(profileHash, sha256);
  return Object.freeze({
    schema_version: 'pilot-cost-estimate.2' as const, campaign: review.campaign, profile_hash: profileHash,
    timing_profile_sha256: review.timingProfileSha256, source_envelope_sha256: review.sourceEnvelopeSha256,
    short_worker_seconds: input.shortWorkerSeconds,
    pilot_reservation_micro_usd: review.pilotReserveMicroUsd, maximum_micro_usd: review.maximumMicroUsd,
    billing_verified: false as const,
  });
}

export function assertPilotReductionCostV2(value: unknown, campaign: string, profileHash: string): void {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  const v = value as ReturnType<typeof freezePilotReductionCostV2>;
  assert.deepEqual(Object.keys(v).sort(), ['billing_verified','campaign','maximum_micro_usd','pilot_reservation_micro_usd',
    'profile_hash','schema_version','short_worker_seconds','source_envelope_sha256','timing_profile_sha256']);
  assert.equal(v.schema_version, 'pilot-cost-estimate.2');
  assert.equal(v.campaign, campaign);
  assert.match(v.profile_hash, sha256);
  assert.equal(v.profile_hash, profileHash);
  assert.match(v.source_envelope_sha256, sha256);
  assert.match(v.timing_profile_sha256, sha256);
  assert.equal(v.billing_verified, false);
  integer(v.short_worker_seconds);
  assert(v.short_worker_seconds <= 420);
  integer(v.maximum_micro_usd);
  integer(v.pilot_reservation_micro_usd);
  assert(v.maximum_micro_usd <= 1_000_000 && v.pilot_reservation_micro_usd <= v.maximum_micro_usd);
}