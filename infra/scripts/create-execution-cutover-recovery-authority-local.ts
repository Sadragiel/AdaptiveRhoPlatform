/** LOCAL authority materialization for the exact approved execution-cutover
 * recovery packet. It performs no AWS calls and refuses stale or mismatched
 * read-only evidence. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {adaptiveReleasePhases, releaseHash} from '../lib/adaptive-release-transaction.js';

const root = resolve(__dirname, '../..');
const proposalDirectory = join(root, 'artifacts/pre-pilot/adaptive-release-execution-cutover-launch-resolution-recovery-proposal-c2709528-0c2f-470e-82f4-5a40dd737d5d');
const baselineDirectory = join(root, 'artifacts/step14b/adaptive-baseline-ac7bd6f1-609a-460f-9280-dca0cfc865e4');
const permissionPath = join(root, 'artifacts/step14b/adaptive-release-permissions-b8274d98-1e09-425f-bcf1-6f7bb81930b7/evidence.json');
const budgetPath = join(root, 'artifacts/step14b/budget-readiness-db19e192-1b37-4695-8664-ae5ddea4b0ab/complete.json');
const expected = {
  approvalId: 'ADAPTIVE-EXECUTION-CUTOVER-LAUNCH-BINDING-RESOLUTION-RECOVERY-20260928215932',
  manifestHash: 'sha256:0bb2b83e34fc2948eb781ccb1dc21a6a9ffc9fa08bc41f634cc73eb6b45e9ce7',
  packetHash: 'sha256:fa2130ac0627cb646e59fc6fc5b48fbdee51f068470bf2f9a1ce8aca5da2d0d7',
  sourceInventoryHash: 'sha256:0bc909cb8dedb3527c7cf51726bab1ef69b48e723aab37c36c34587f83453f17',
  permissionReadbackHash: 'sha256:d292536de38ae18490ab5b268c5b81ef669a6c8ed9a3a606a6b1407c4ce08839',
  executionHash: 'sha256:17ac37d7531c6dc7618ae3fb0abcbbc5a1b1931e5eeaf96d7348bf1c135d25a0',
  controlHash: 'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const;

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const fileHash = (path: string) => 'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath = join(proposalDirectory, 'packet.json');
const proposalPath = join(proposalDirectory, 'proposal.json');
const packet = readJson(packetPath);
const proposal = readJson(proposalPath);
assert.equal(fileHash(packetPath), expected.packetHash);
assert.equal(packet.proposalManifestHash, expected.manifestHash);
assert.equal(packet.run.group.approvalId, expected.approvalId);
assert.equal(packet.run.manifest.sourceInventoryHash, expected.sourceInventoryHash);
assert.equal(proposal.manifest.sourceInventoryHash, expected.sourceInventoryHash);
assert.deepEqual(packet.run.phases, ['execution-cutover', 'parent-cutover', 'upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites, 9);
assert.equal(packet.run.manifest.fundingAuthorized, false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized, false);

const baseline = readJson(join(baselineDirectory, 'complete.json'));
const execution = readJson(join(baselineDirectory, 'ExecutionPlane-live-template-hash.json'));
const control = readJson(join(baselineDirectory, 'ControlPlane-live-template-hash.json'));
assert.equal(baseline.readOnly, true);
assert.equal(baseline.inspectedClusterIdle, true);
assert.equal(baseline.inspectedWorkflowsIdle, true);
assert.equal(execution.sha256, expected.executionHash.slice(7));
assert.equal(control.sha256, expected.controlHash.slice(7));
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'], expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'], expected.controlHash);
for (const status of ['RUNNING', 'PENDING']) assert.deepEqual(readJson(join(baselineDirectory, `ecs-${status}.json`)).taskArns, []);
const workflowEvidence = readdirSync(baselineDirectory).filter(name => name.endsWith('-running.json'));
assert.equal(workflowEvidence.length, 8);
for (const name of workflowEvidence) assert.deepEqual(readJson(join(baselineDirectory, name)).executions, []);

const permission = readJson(permissionPath);
assert.equal(permission.readOnly, true);
assert.equal(permission.permissionReadbackHash, expected.permissionReadbackHash);
const budget = readJson(budgetPath);
assert.equal(budget.readOnly, true);
assert.equal(budget.launchAuthorized, false);
assert.equal(budget.summaries.length, 2);
assert.equal(budget.summaries.find((row: any) => row.validated.scope === 'account').validated.limitMicroUsd, 20_000_000);
assert.equal(budget.summaries.find((row: any) => row.validated.scope === 'dev').validated.limitMicroUsd, 8_000_000);

const now = Math.floor(Date.now() / 1000);
const baselineCompletedAt = Math.floor(Date.parse(baseline.completedAt) / 1000);
const permissionObservedAt = Math.floor(Date.parse(permission.observedAt) / 1000);
const budgetObservedAt = Math.floor(Date.parse(budget.observedAt) / 1000);
for (const [label, at, maximumAge] of [['baseline', baselineCompletedAt, 900], ['permissions', permissionObservedAt, 900], ['budgets', budgetObservedAt, 900]] as const) {
  assert(now >= at && now - at <= maximumAge, `${label} evidence is stale`);
}

const approval = {
  schemaVersion: '14B.adaptive-release-approval-record.1',
  approvalId: expected.approvalId,
  manifestHash: expected.manifestHash,
  issuedAt: packet.run.group.issuedAt,
  expiresAt: packet.run.group.expiresAt,
  deploymentAuthorized: true,
};
assert(now < approval.expiresAt, 'approval expired');
const approvalPath = join(proposalDirectory, 'approval.json');
const approvalRaw = JSON.stringify(approval) + '\n';
if (existsSync(approvalPath)) assert.equal(readFileSync(approvalPath, 'utf8'), approvalRaw);
else writeFileSync(approvalPath, approvalRaw, {flag: 'wx'});

const groupHash = releaseHash({
  group: packet.run.group,
  selected: packet.run.phases ?? adaptiveReleasePhases,
  external: packet.run.externalDependencies ?? {},
  ...(packet.run.historicalDependencies ? {historical: packet.run.historicalDependencies} : {}),
  ...(packet.run.inProgressAdoptions ? {adoptions: packet.run.inProgressAdoptions} : {}),
  ...(packet.run.auxiliaryAdoptions ? {auxiliaryAdoptions: packet.run.auxiliaryAdoptions} : {}),
});
const quiescenceEvidence = {
  baseline: {completedAt: baseline.completedAt, calls: baseline.calls, knownStateMachines: baseline.knownStateMachines},
  stacks: {execution: expected.executionHash, control: expected.controlHash},
  tasks: {running: [], pending: []},
  workflows: Object.fromEntries(workflowEvidence.sort().map(name => [name, []])),
};
const adaptiveEvidence = {
  stacks: quiescenceEvidence.stacks,
  permissionReadbackHash: expected.permissionReadbackHash,
  packetHash: expected.packetHash,
  sourceInventoryHash: expected.sourceInventoryHash,
};
const readiness = {
  schemaVersion: '14B.adaptive-release-readiness.1',
  region: 'us-east-1',
  observedAt: now,
  expiresAt: now + 300,
  groupHash,
  permissionReadbackHash: expected.permissionReadbackHash,
  financialEvidenceHash: releaseHash(budget),
  quiescenceEvidenceHash: releaseHash(quiescenceEvidence),
  adaptiveReadbackHash: releaseHash(adaptiveEvidence),
  approvalEvidenceHash: releaseHash(approval),
  tasksIdle: true,
  workflowsIdle: true,
  scheduledWatchdogAccepted: true,
  fundingAuthorized: false,
  workloadLaunchAuthorized: false,
};
const label = process.argv[2];
assert(label === 'preflight' || label === 'apply', 'authority label must be preflight or apply');
const readinessPath = join(proposalDirectory, `readiness-${label}.json`);
const authorityPath = join(proposalDirectory, `authority-${label}.json`);
writeFileSync(readinessPath, JSON.stringify(readiness) + '\n', {flag: 'wx'});
writeFileSync(authorityPath, JSON.stringify({
  schemaVersion: '14B.adaptive-release-authority-evidence.1',
  createdAt: new Date(now * 1000).toISOString(),
  approvalId: expected.approvalId,
  manifestHash: expected.manifestHash,
  packetHash: expected.packetHash,
  sourceInventoryHash: expected.sourceInventoryHash,
  baselineDirectory: baselineDirectory.slice(root.length + 1).replaceAll('\\', '/'),
  permissionPath: permissionPath.slice(root.length + 1).replaceAll('\\', '/'),
  budgetPath: budgetPath.slice(root.length + 1).replaceAll('\\', '/'),
  readiness,
  awsCalls: 0,
  awsWrites: 0,
}, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({status: 'PASS_LOCAL_AUTHORITY', label, approvalPath, readinessPath, authorityPath, readinessExpiresAt: readiness.expiresAt, groupHash}, null, 2));
