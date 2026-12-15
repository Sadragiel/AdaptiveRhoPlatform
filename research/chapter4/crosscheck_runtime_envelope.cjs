const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { estimateEnvelope, monthlyExecutionCap } = require(
  path.join(process.argv[2], 'infra/lib/execution-envelope.ts')
);
const audited = JSON.parse(fs.readFileSync(path.join(__dirname, 'protocol/full-series-budget-audit.json'), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const rates = {
  id: 'chapter4-envelope-cross-check', validUntilEpochSeconds: now + 3600,
  cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2,
};
const reserve = (workers, deadline) => estimateEnvelope({
  version: '14A.1', region: 'us-east-1', environment: 'dev',
  imageDigest: 'sha256:' + 'a'.repeat(64), maxTaskStarts: workers, maxConcurrentTasks: workers,
  taskDeadlineSeconds: deadline, stopGraceSeconds: 20, vcpu: 1, memoryGiB: 2,
  overheadMicroUsd: 45000, maximumMicroUsd: 100000,
}, rates, now).reservedMicroUsd;

const volumes = [300 * (reserve(1, 180) + reserve(2, 180)), 600 * reserve(2, 180), 1800 * reserve(2, 600)];
assert.deepEqual(volumes, audited.blocks.map(row => row.internal_reserve_micro_usd));
const cumulative = audited.observed_ledger_reserved_micro_usd + volumes.reduce((a, b) => a + b);
assert.equal(cumulative, audited.full_required_cap_micro_usd_at_current_overhead);
assert.throws(() => monthlyExecutionCap(cumulative), /invalid monthly execution cap/);
assert.throws(() => monthlyExecutionCap(audited.s6_alone_required_cap_micro_usd), /invalid monthly execution cap/);
console.log(JSON.stringify({ matchedBudgetAudit: true, internalMicroUsdByBlock: volumes,
  cumulativeMicroUsd: cumulative, s6AndFullRejectedByCurrentRuntime: true }));
