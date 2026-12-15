/** LOCAL ONLY: adopt completed immutable publications, inspect a normalized
 * first-phase proposal, and reject an impossible unchanged reserve composition.
 * No AWS SDK, child process, credentials, clock renewal or cloud mutation. */
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync} from 'node:fs';
import {join, resolve, relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adoptAdaptivePublishedInputs} from '../lib/adaptive-published-inputs.js';
import {reviewAdaptiveReservationFeasibility} from '../lib/adaptive-reservation-feasibility.js';
import {estimateCampaignV2} from '../lib/scientific-campaign-v2.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {patchUpstreamValidatorV2} from '../lib/scientific-upstream-deployment-v2.js';
import {adaptiveOperatingEstimate} from '../lib/adaptive-operating-estimate.js';
import {costMicroUsdV2} from '../lib/scientific-request-volume-v2.js';

assert.equal(process.argv.length, 2);
const root = resolve(__dirname, '../..'), artifacts = join(root, 'artifacts/step14b');
const receiptDir = 'adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329';
const permissionDir = 'adaptive-upstream-publication-preflight-3bae0320-1e50-4c5a-a90b-5015b6ab242c';
const baselineDir = 'adaptive-baseline-109f7bac-570e-47e1-8a67-a394804aa756';
const packetDir = 'adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03';
const sources: Record<string, string> = {};
for (const file of ['infra/lib/adaptive-operating-estimate.ts', 'infra/lib/adaptive-cost-inventory.ts',
  'infra/lib/scientific-request-volume-v2.ts', 'infra/scripts/support/local-dynamo-cost-trace.ts',
  'infra/scripts/review-adaptive-cutover-inputs-local.ts']) sources[file] = contentHash(readFileSync(join(root,file)));
function read(path: string) {
  const bytes = readFileSync(path); sources[relative(root, path).replaceAll('\\', '/')] = contentHash(bytes);
  return JSON.parse(bytes.toString('utf8'));
}
const art = (path: string) => read(join(artifacts, path));
const complete = art(receiptDir + '/complete.json');
const pins = art(permissionDir + '/local-pins.json'), manifest = art(packetDir + '/manifest.json');
assert.equal(manifest.campaign, 'v2-adaptive-acceptance-20260917');
assert.equal(pins.image.manifestDigest, 'sha256:ac673a8075167f3acb07ada0a80f2664d29c658d68f3640dd3fd0251231a8548');
const sourceBytes: Record<string, Buffer> = {}, downloaded: Record<string, {versionId: string; bytes: Buffer}> = {};
for (const o of pins.objects) {
  assert(!o.file.includes('..'));
  sourceBytes[o.name] = readFileSync(join(artifacts, o.file));
  const matches = readdirSync(join(artifacts, receiptDir)).filter(n => n.startsWith(o.name + '-download-') && n.endsWith('.json'));
  assert(matches.length > 0);
  for (const name of matches) {
    const metadata = art(receiptDir + '/' + name);
    assert(!metadata.file.includes('/') && !metadata.file.includes('\\'));
    const bytes = readFileSync(join(artifacts, receiptDir, metadata.file));
    assert.equal(contentHash(bytes), o.sha256); assert.equal(bytes.length, o.bytes);
    assert.equal(metadata.version_id, complete.verified.find((v: any) => v.name === o.name).version_id);
    downloaded[o.name] = {versionId: metadata.version_id, bytes};
  }
}
const adopted = adoptAdaptivePublishedInputs({complete, approved: pins.objects, sourceBytes, downloaded,
  image: {tag: manifest.imageTag, digest: pins.image.manifestDigest, configDigest: pins.image.configDigest}});

const hosts = art(receiptDir + '/configured-hosts.json');
const technical = read(join(root, 'configs/adaptive-technical-envelope.json'));
const operatingConfig = read(join(root, 'configs/adaptive-operating-budget-review-20260917.json'));
const operating = adaptiveOperatingEstimate(operatingConfig);
assert.equal(technical.adaptive.maximumTelemetrySamplesPerWorker, operatingConfig.adaptive.samples);
const pricing = read(join(root, 'configs/adaptive-pricing-review-20260917.json'));
assert.equal(pricing.purpose, 'OFFLINE_RESERVATION_FEASIBILITY_ONLY');
assert.equal(pricing.region, 'us-east-1'); assert.equal(pricing.architecture, 'X86_64');
assert.equal(pricing.discountsOrFreeTierAssumed, false);
const price = (id: string) => {
  const r = pricing.rates.filter((v: any) => v.id === id); assert.equal(r.length, 1); return r[0];
};
const bound = (id: string) => {
  const r = price(id), rounded = Math.ceil(Number(r.usdPerUnit) * 1000000 / (r.conversionDivisor ?? 1));
  assert.equal(rounded, r.roundedUpMicroUsd ?? r.roundedUpMicroUsdPerSecond ?? r.roundedUpMicroUsdPerRequest);
  return rounded;
};
const old = art('launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json');
assert.equal(old.rates.cpuMicroUsdPerSecond, bound('fargate-cpu'));
assert.equal(old.rates.memoryMicroUsdPerGiBSecond, bound('fargate-memory'));
assert.equal(old.rates.ipv4MicroUsdPerSecond, bound('public-ipv4'));
const now = Math.floor(Date.now() / 1000);
// Do not extend this recorded expiry. Failure means inspect/review anew.
assert(old.rates.validUntilEpochSeconds > now);
const parent = estimateCampaignV2(old.envelope, old.rates, now);
assert.equal(parent.reservedMicroUsd, 973440);
assert.equal(technical.finance.maximumCombinedReserveMicroUsd, 1000000);
assert.equal(technical.adaptive.maximumWorkerStarts, 8);
assert.equal(technical.adaptive.maximumConcurrentWorkers, 2);
const gateway = hosts.snap.gateway.function.Configuration;
assert.equal(gateway.MemorySize, 512); assert.equal(gateway.Timeout, 15);
assert.deepEqual(gateway.Architectures, ['x86_64']);
const runtime = JSON.parse(gateway.Environment.Variables.ADAPTIVE_RHO_REGISTRY_PROFILE).runtime;
assert.equal(runtime.taskSeconds, 60); assert.equal(runtime.stopGraceSeconds, 30);
const scenario = (maximumSamples: number, initializationSeconds: number) => ({
  maximumSamples, initializationSeconds,
  result: reviewAdaptiveReservationFeasibility({
    parentReservedMicroUsd: parent.reservedMicroUsd, maximumCombinedMicroUsd: technical.finance.maximumCombinedReserveMicroUsd,
    maximumStarts: technical.adaptive.maximumWorkerStarts, maximumWorkers: technical.adaptive.maximumConcurrentWorkers,
    maximumSamples, taskSeconds: runtime.taskSeconds, stopGraceSeconds: runtime.stopGraceSeconds,
    imageDigest: runtime.imageDigest, rates: old.rates, now,
    gateway: {memoryMiB: gateway.MemorySize, timeoutSeconds: gateway.Timeout, initializationSeconds},
    lambdaGiBSecondMicroUsd: bound('lambda-duration'), lambdaRequestMicroUsd: bound('lambda-request'),
  }),
});
const scenarios = [scenario(2, 1), scenario(16, 1), scenario(16, 10)];
assert(scenarios.every(s => s.result.verdict === 'REJECT_EXISTING_RESERVE_COMBINATION'));

// Investigate a less intrusive alternative before suggesting a higher cap.
// This is ONLY a prospective new-campaign allocation; no historical ledger is
// read as spendable money, refunded, changed or overwritten. All six-stage
// counted costs and the old uncertainty line are deliberately retained.
const oldLocal = JSON.parse(JSON.stringify(old).replaceAll('<ACCOUNT_ID>', '0'.repeat(12)));
const legacyBudget = {envelope: oldLocal.envelope, rates: oldLocal.rates, validator: oldLocal.validator,
  launch: oldLocal.grant, observerAvailableMicroUsd: 200000, remainingServicesMicroUsd: 650000};
// Replay the archived worksheet's valid historical window only to compare
// allocations. The archived grant is expired today and is NEVER renewed here.
const historicalComparisonClock = oldLocal.grant.deadline - 3600;
const oldWorksheet = scientificRunCostV2(legacyBudget, historicalComparisonClock);
assert.equal(oldWorksheet.estimatedMicroUsd, 823136);
const revisedBudget = structuredClone(legacyBudget);
const allocations = operatingConfig.parentAllocations;
revisedBudget.envelope.overheadMicroUsd = allocations.overheadMicroUsd;
revisedBudget.validator.otherOverheadMicroUsd = allocations.validatorOtherMicroUsd;
revisedBudget.observerAvailableMicroUsd = allocations.observerAvailableMicroUsd;
revisedBudget.remainingServicesMicroUsd = allocations.remainingServicesMicroUsd;
revisedBudget.launch.otherServicesMicroUsd = allocations.launchOtherMicroUsd;
const revisedWorksheet = scientificRunCostV2(revisedBudget, historicalComparisonClock);
assert.deepEqual(revisedWorksheet.lines, oldWorksheet.lines, 'must not weaken any priced service line');
assert.deepEqual(revisedWorksheet.derived, oldWorksheet.derived);
assert.equal(revisedWorksheet.reservedMicroUsd, operating.parentReserveMicroUsd);
// Extra immutable routing reads: even a maximum-size 400KiB DynamoDB item
// uses100 strongly consistent4KiB units. No cached/free reads assumed.
const registryReadAllowance = Math.ceil(264 * 100 * 125 / 1000);
assert.equal(registryReadAllowance, 3300);
const controlTemplate = art(baselineDir + '/ControlPlane-template.json');
assert.equal(controlTemplate.Resources.ControlMetadata660AF1B4.Properties.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled, true);
assert.equal(controlTemplate.Resources.DistinguishedPoints71F0AF7F.Properties.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled, false);
const pitrAllowance = costMicroUsdV2(operatingConfig.parentAdditional.pitrBytesMonth, operatingConfig.rates.pitrNanoUsdPerGBMonth, 1e9);
assert.equal(pitrAllowance, 4000);
assert.equal(registryReadAllowance, operating.parentRoutingMicroUsd);
assert.equal(pitrAllowance, operating.parentPitrMicroUsd);
assert(revisedWorksheet.otherServicesMicroUsd + registryReadAllowance + pitrAllowance <= revisedBudget.launch.otherServicesMicroUsd);
assert.equal(revisedWorksheet.estimatedMicroUsd + registryReadAllowance + pitrAllowance, operating.parentModelMicroUsd);
const rebalance = {
  status: 'PROSPECTIVE_ALLOCATION_ONLY_NOT_A_FULL_COST_PASS',
  historicalComparisonClock, archivedGrantDeadline: oldLocal.grant.deadline,
  archivedGrantValidForCurrentRun: false,
  oldParentReserveMicroUsd: oldWorksheet.reservedMicroUsd,
  proposedParentReserveMicroUsd: revisedWorksheet.reservedMicroUsd,
  unchangedLegacyPricedSubtotalMicroUsd: revisedWorksheet.estimatedMicroUsd,
  additionalRegistryReadAllowanceMicroUsd: registryReadAllowance,
  additionalPitrFirstMonthMicroUsd: pitrAllowance,
  prospectiveParentSubtotalMicroUsd: revisedWorksheet.estimatedMicroUsd + registryReadAllowance + pitrAllowance,
  remainingCombinedCapMicroUsd: 1000000 - revisedWorksheet.reservedMicroUsd,
  everyLegacyPricedLineUnchanged: true, allSixLegacyStagesStillConservativelyPriced: true,
  proposedAllocations: allocations,
  ledgerRefundMicroUsd: 0, existingGrantsChanged: false, finalAdaptiveAllowanceAudited: false,
  caveats: ['Existing legacy non-compute service prices and volume audit are historical; refresh before approval.',
    'No positive financial acceptance: full adaptive service inventory and timing review still missing.',
    'Published runtime code, current AWS and historical reservations are untouched.'],
};

const localEvidence = ['adaptive-controller-local-1789649110195', 'adaptive-controller-local-1789649388477'].map((folder, index) => {
  const proof = art(folder + '/verification.json'), trace = art(folder + '/local-cost-trace.json'), scope = art(folder + '/scope.json');
  assert.equal(proof.status, 'PASS_LOCAL_ADAPTIVE_CONTROLLER_HOST'); assert.equal(scope.maximumSamples, index === 0 ? 16 : 8);
  if (index === 1) assert.equal(proof.maximumSamples, 8);
  assert.deepEqual(proof.desiredWorkers, [1, 2]); assert.equal(proof.syntheticEcsS3TimeTelemetryMoney, true);
  assert.equal(proof.scienceSuccess, false); assert.equal(proof.awsCalls, 0); assert.equal(trace.awsCalls, 0);
  assert.equal(proof.activeReservations, 0); assert.equal(trace.workloadCommands, 295);
  for (const [path, pin] of Object.entries(proof.sourcePins)) {
    const bytes = readFileSync(join(root, path)); assert.equal(contentHash(bytes), pin);
    sources[path] = pin as string;
  }
  return {folder, maximumSamples: scope.maximumSamples, proof, traceSummary: {workloadCommands: trace.workloadCommands, shadowReadsExcluded: trace.diagnosticShadowReadsExcluded,
    maximumObservedItemBytes: trace.maximumObservedItemBytes, readUnits: trace.readUnits, writeUnits: trace.writeUnits,
    modeledMicroUsdAtPublicRates: trace.modeledMicroUsdAtPublicRates, financialPass: false},
    wholeCampaignVolumeProof: false};
});

// A normalized local first-phase diff consumes the actual image digest. It is
// NOT an AWS template: real-account hashing must be done afresh in memory.
const savedBaseline = art(baselineDir + '/ExecutionPlane-template.json');
const b = JSON.parse(JSON.stringify(savedBaseline).replaceAll('<ACCOUNT_ID>', '0'.repeat(12)));
const target = {account: '0'.repeat(12), campaignId: manifest.campaign,
  configurationHash: manifest.configurationHash, scopeHash: manifest.scopeHash,
  validatorImageDigest: adopted.image.digest};
const patch = patchUpstreamValidatorV2(b, contentHash(Buffer.from(JSON.stringify(b))), target);
assert.deepEqual(patch.modified, ['ScientificV2ValidatorFunction']);
assert.equal(patch.added.length, 1); assert.equal(patch.removed.length, 0);
for (const [id, r] of Object.entries(b.Resources)) if (id !== 'ScientificV2ValidatorFunction') assert.deepEqual(patch.template.Resources[id], r);

const out = join(artifacts, 'adaptive-cutover-local-review-' + randomUUID());
mkdirSync(out);
function save(name: string, v: unknown) {
  const fd = openSync(join(out, name), 'wx', 0o600);
  try {writeSync(fd, JSON.stringify(v, null, 2) + '\n'); fsyncSync(fd);} finally {closeSync(fd);}
}
save('published-inputs.json', adopted);
const result = {at: new Date().toISOString(), sourceHashes: sources, awsAccountCalls: 0, awsWrites: 0,
  publicPricingRead: true, normalizedPreviewOnly: true,
  firstPhase: {phase: patch.phase, modified: patch.modified, added: patch.added, removed: patch.removed,
    templateHashNormalized: contentHash(Buffer.from(JSON.stringify(patch.template))), deploymentAuthorized: false},
  reservationFeasibility: {parent, scenarios, allArePartialPlanningBoundsNotInvoiceEstimates: true},
  prospectiveRebalance: rebalance,
  operatingEstimate: operating, localEvidence,
  telemetryDecision: {maximumSamplesPerWorker: 8, scope: 'one technical test; not AWS launch permission'},
  financialEvidenceVerified: false, deploymentAuthorized: false, activationAuthorized: false,
  fundingAuthorized: false, launchAuthorized: false,
  remaining: ['receipt-driven resumable multi-phase runner', 'full nonoverlapping service worksheet',
    'final grouped publication/IAM/activation inventory', 'separate deployment and run approvals']};
save('review.json', result);
console.log(JSON.stringify({directory: relative(root, out), publishedInputs: adopted.objects.length,
  firstPhase: result.firstPhase, minimumPartialCombinedReserveMicroUsd: scenarios[0].result.partialCombinedReserveMicroUsd,
  financialEvidenceVerified: false, awsAccountCalls: 0, awsWrites: 0}, null, 2));
