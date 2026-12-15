/** Local saved-evidence sensitivity review. No AWS calls or modified grants.
 * Measured fixture sizes are observations, never production size guarantees. */
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync} from 'node:fs';
import {resolve, join, relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveHostCostScenario, adaptiveGatewayItemSensitivity} from '../lib/adaptive-cost-inventory.js';
assert.equal(process.argv.length, 2);
const root = resolve(__dirname, '../..'), art = join(root, 'artifacts/step14b');
const sources: Record<string, string> = {};
const read = (p: string) => {const b = readFileSync(join(root, p)); sources[p] = contentHash(b); return JSON.parse(b.toString());};
const rebalance = read('artifacts/step14b/adaptive-cutover-local-review-f0d4e5af-6f90-4f42-b8e1-b7ad39e45efe/review.json').prospectiveRebalance;
assert.equal(rebalance.proposedParentReserveMicroUsd, 828440);
assert.equal(rebalance.everyLegacyPricedLineUnchanged, true);
assert.equal(rebalance.prospectiveParentSubtotalMicroUsd, 826436);
const technical = read('configs/adaptive-technical-envelope.json');
assert.equal(technical.finance.maximumCombinedReserveMicroUsd, 1000000);
const measurements: {file: string; category: string; canonicalBytes: number}[] = [];
const folders = ['adaptive-worker-local-1789558000087', 'adaptive-observer-local-1789558739417'];
for (const folder of folders) {
  read('artifacts/step14b/'+folder+'/verification.json');
  for (const file of readdirSync(join(art, folder)).filter(n => /^(session|pending|activated|bootstrap(?:-\d+)?|sample-\d+|raw-\d+-\d+)\.json$/.test(n))) {
    const path = 'artifacts/step14b/'+folder+'/'+file, value = read(path);
    measurements.push({file: path, category: /^(session|pending|activated)/.test(file) ? 'session' : file.startsWith('bootstrap') ? 'bootstrap' : 'sample',
      canonicalBytes: Buffer.byteLength(JSON.stringify(value))});
  }
}
const maximum = (category: string) => Math.max(...measurements.filter(m => m.category === category).map(m => m.canonicalBytes));
assert(measurements.length >= 12);
const scenarios = [];
for (const samples of [8, 16]) {
  const compute = adaptiveHostCostScenario({starts: 8, samples, ticks: 8, windowSeconds: 3600,
    initializationSeconds: 10, controllerTimeoutSeconds: 125, completionTimeoutSeconds: 125});
  for (const [label, sessionItemBytes, bootstrapItemBytes] of [
    ['small-operational-hypothesis-not-proven', 16*1024, 32*1024],
    ['larger-operational-hypothesis-not-proven', 32*1024, 64*1024],
    // 400KiB is a service maximum, not a prediction of a legitimate campaign's rows.
    ['service-item-maximum-stress-not-estimate', 400*1024, 400*1024],
  ] as const) {
    const gateway = adaptiveGatewayItemSensitivity({starts: 8, samples, sessionItemBytes, bootstrapItemBytes,
      grantItemBytes: 4096, healthItemBytes: 1024, sampleItemBytes: 4096, parentReserveMicroUsd: 828440,
      adaptiveComputeMicroUsd: compute.microUsd, readNanoUsd: 125, writeNanoUsd: 625});
    scenarios.push({label, samples, sessionItemBytes, bootstrapItemBytes, compute, gateway});
  }
}
const sourceFiles = ['infra/lib/adaptive-cost-inventory.ts', 'infra/lib/adaptive-worker-gateway.ts',
  'infra/lib/adaptive-worker-inbox.ts', 'infra/lib/adaptive-session-store.ts', 'infra/lib/adaptive-runtime-registry.ts',
  'infra/lib/adaptive-registered-hosts.ts', 'infra/lib/adaptive-launch-evidence.ts', 'infra/lib/adaptive-admission-budget.ts'];
for (const p of sourceFiles) sources[p] = contentHash(readFileSync(join(root, p)));
const report = {
  schemaVersion: '14B.adaptive-item-cost-review.1', at: new Date().toISOString(), awsCalls: 0, awsWrites: 0,
  directionApproved: 'new-campaign-reserve-rebalance-inside-USD1-no-AWS-writes',
  parent: {reserveMicroUsd: 828440, retainedPricedSubtotalMicroUsd: 826436, allLegacyPricedLinesPreserved: true,
    existingGrantsChanged: false, ledgerRefundMicroUsd: 0},
  prices: {region: 'us-east-1', reviewedDate: '2026-09-17', readNanoUsd: 125, writeNanoUsd: 625,
    source: 'https://aws.amazon.com/dynamodb/pricing/',
    billingSemantics: 'https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/read-write-operations.html',
    noFreeTierOrCredits: true},
  measurements, observedCanonicalMaximumBytes: {session: maximum('session'), bootstrap: maximum('bootstrap'), sample: maximum('sample')},
  measurementLimitations: ['Historical local scenarios, not production or exhaustive maximum-state evidence.',
    'Canonical JSON bytes exclude DynamoDB attribute names and metadata.',
    'Scenario item sizes and 10-second init are explicit hypotheses, not observed upper bounds.',
    'Eight samples is sensitivity only; no reduction from sixteen is silently selected.'],
  scenarios,
  idleWatchdog: {scope: 'separate-monthly-planning-not-experiment', calls30Days: 43200,
    fullTimeoutAnd10SecondInitMicroUsd: 43200*(Math.ceil(0.5*65*17)+1),
    warmOneSecondNoInitMicroUsd: 43200*(Math.ceil(0.5*17)+1),
    warning: 'Sensitivity endpoints, not measured idle costs. Excludes reads, logs and storage. Activation needs an explicit finite operating window and fresh monthly evidence.'},
  financialPass: false, deploymentAuthorized: false, fundingAuthorized: false, launchAuthorized: false,
  remaining: ['complete caller/item-size inventory or measured operational allowances with explicit residual risk',
    'noncompute adaptive services and timing', 'receipt-driven deployment sequence and scoped AWS approval'], sources,
};
const out = join(art, 'adaptive-item-cost-review-'+randomUUID()); mkdirSync(out);
const fd = openSync(join(out, 'review.json'), 'wx', 0o600);
try {writeSync(fd, JSON.stringify(report, null, 2)+'\n'); fsyncSync(fd);} finally {closeSync(fd);}
console.log(JSON.stringify({directory: relative(root, out), observedCanonicalMaximumBytes: report.observedCanonicalMaximumBytes,
  scenarios: scenarios.map(s => ({samples: s.samples, label: s.label, partialMicroUsd: s.gateway.partialCombinedMicroUsd,
    remainingMicroUsd: s.gateway.remainingForOmittedMicroUsd})), financialPass: false, awsCalls: 0}, null, 2));
