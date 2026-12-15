/** LOCAL ONLY. Binds the exact user-approved post-launch-binding packet to
 * fresh read-only evidence. It performs no AWS calls or writes. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases, releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

const root = resolve(__dirname, '../..');
const proposalDirectory = join(root, 'artifacts/pre-pilot/adaptive-post-launch-binding-continuation-proposal-67fba2dd-fa59-4416-ba15-6b73b9f4af22');
const baselineDirectory = join(root, 'artifacts/step14b/adaptive-baseline-4885e794-86e6-4a30-9611-336ca0441335');
const permissionPath = join(root, 'artifacts/step14b/adaptive-release-permissions-5759493e-584a-4a3c-ba18-c286c9b30920/evidence.json');
const budgetPath = join(root, 'artifacts/step14b/budget-readiness-1c61ae05-5ad0-487a-83f4-b5312ac67b05/complete.json');
const expected = {
  approvalId: 'ADAPTIVE-POST-LAUNCH-BINDING-CONTINUATION-20260930193033',
  manifestHash: 'sha256:4a7b184cb14cbaea0cab90a76182fceccd1c1bcd1e4dfac276f52d0c0c035796',
  packetHash: 'sha256:9f6e6e46ef39f6f6116a6cdf51ff29d30c19db689d72ca655601bca1401c89b1',
  sourceInventoryHash: 'sha256:580bb947fc61e3974f3f68af79183295a3d3b62f41f908393c47f3ef97782fba',
  permissionReadbackHash: 'sha256:d292536de38ae18490ab5b268c5b81ef669a6c8ed9a3a606a6b1407c4ce08839',
  executionHash: 'sha256:2f0331c7049b9f7dad2c2e0b8a2549fb9e01f89ef2970a36e475a2464e45b24d',
  controlHash: 'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const;

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const fileHash = (path: string) => 'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath = join(proposalDirectory, 'packet.json');
const proposalPath = join(proposalDirectory, 'proposal.json');
const packet = read(packetPath);
const proposal = read(proposalPath);
assert.equal(fileHash(packetPath), expected.packetHash);
assert.equal(packet.proposalManifestHash, expected.manifestHash);
assert.equal(proposal.packetHash, expected.packetHash);
assert.equal(packet.run.group.approvalId, expected.approvalId);
assert.equal(packet.run.manifest.sourceInventoryHash, expected.sourceInventoryHash);
assert.deepEqual(packet.run.phases, ['execution-cutover', 'parent-cutover', 'upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites, 9);
assert.equal(proposal.effects.maximumAuxiliaryWrites, 0);
assert.equal(packet.run.manifest.fundingAuthorized, false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized, false);

const inventory = Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path => [path, contentHash(readFileSync(join(root, path)))]));
assert.equal(releaseHash(inventory), expected.sourceInventoryHash, 'approved source inventory changed');

const baseline = read(join(baselineDirectory, 'complete.json'));
const execution = read(join(baselineDirectory, 'ExecutionPlane-live-template-hash.json'));
const control = read(join(baselineDirectory, 'ControlPlane-live-template-hash.json'));
const permission = read(permissionPath);
const budget = read(budgetPath);
assert.equal(baseline.readOnly, true);
assert.equal(baseline.inspectedClusterIdle, true);
assert.equal(baseline.inspectedWorkflowsIdle, true);
assert.equal('sha256:' + execution.sha256, expected.executionHash);
assert.equal('sha256:' + control.sha256, expected.controlHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'], expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'], expected.controlHash);
for (const status of ['RUNNING', 'PENDING']) assert.deepEqual(read(join(baselineDirectory, `ecs-${status}.json`)).taskArns, []);
const workflows = readdirSync(baselineDirectory).filter(name => name.endsWith('-running.json'));
assert.equal(workflows.length, 8);
for (const name of workflows) assert.deepEqual(read(join(baselineDirectory, name)).executions, []);
assert.equal(permission.readOnly, true);
assert.equal(permission.permissionReadbackHash, expected.permissionReadbackHash);
assert.equal(budget.readOnly, true);
assert.equal(budget.summaries.find((row: any) => row.validated.scope === 'account').validated.limitMicroUsd, 20_000_000);
assert.equal(budget.summaries.find((row: any) => row.validated.scope === 'dev').validated.limitMicroUsd, 8_000_000);

const now = Math.floor(Date.now() / 1000);
for (const [name, at, maxAge] of [
  ['baseline', Date.parse(baseline.completedAt) / 1000, 900],
  ['permissions', Date.parse(permission.observedAt) / 1000, 900],
  ['budgets', Date.parse(budget.observedAt) / 1000, 900],
] as const) assert(now >= at && now - at <= maxAge, `${name} evidence is stale`);
assert(now < packet.milestones.specification.deadline, 'service window expired');
assert(now < packet.run.group.expiresAt, 'approval expired');

const approval = {schemaVersion: '14B.adaptive-release-approval-record.1', approvalId: expected.approvalId,
  manifestHash: expected.manifestHash, issuedAt: packet.run.group.issuedAt, expiresAt: packet.run.group.expiresAt,
  deploymentAuthorized: true};
const approvalPath = join(proposalDirectory, 'approval.json');
const approvalRaw = JSON.stringify(approval) + '\n';
if (existsSync(approvalPath)) assert.equal(readFileSync(approvalPath, 'utf8'), approvalRaw);
else writeFileSync(approvalPath, approvalRaw, {flag: 'wx'});

const groupHash = releaseHash({group: packet.run.group, selected: packet.run.phases ?? adaptiveReleasePhases,
  external: packet.run.externalDependencies ?? {},
  ...(packet.run.historicalDependencies ? {historical: packet.run.historicalDependencies} : {}),
  ...(packet.run.inProgressAdoptions ? {adoptions: packet.run.inProgressAdoptions} : {}),
  ...(packet.run.auxiliaryAdoptions ? {auxiliaryAdoptions: packet.run.auxiliaryAdoptions} : {})});
const quiescence = {baseline: {completedAt: baseline.completedAt, calls: baseline.calls, knownStateMachines: baseline.knownStateMachines},
  stacks: {execution: expected.executionHash, control: expected.controlHash}, tasks: {running: [], pending: []},
  workflows: Object.fromEntries(workflows.sort().map(name => [name, []]))};
const adaptive = {stacks: quiescence.stacks, permissionReadbackHash: expected.permissionReadbackHash,
  packetHash: expected.packetHash, sourceInventoryHash: expected.sourceInventoryHash};
const readiness = {schemaVersion: '14B.adaptive-release-readiness.1', region: 'us-east-1', observedAt: now,
  expiresAt: Math.min(now + 300, packet.milestones.specification.deadline), groupHash,
  permissionReadbackHash: expected.permissionReadbackHash, financialEvidenceHash: releaseHash(budget),
  quiescenceEvidenceHash: releaseHash(quiescence), adaptiveReadbackHash: releaseHash(adaptive),
  approvalEvidenceHash: releaseHash(approval), tasksIdle: true, workflowsIdle: true,
  scheduledWatchdogAccepted: true, fundingAuthorized: false, workloadLaunchAuthorized: false};
const label = process.argv[2];
assert(label === 'preflight' || label === 'apply', 'authority label must be preflight or apply');
const readinessPath = join(proposalDirectory, `readiness-${label}.json`);
const authorityPath = join(proposalDirectory, `authority-${label}.json`);
writeFileSync(readinessPath, JSON.stringify(readiness) + '\n', {flag: 'wx'});
writeFileSync(authorityPath, JSON.stringify({schemaVersion: '14B.adaptive-release-authority-evidence.1',
  createdAt: new Date(now * 1000).toISOString(), approvalId: expected.approvalId,
  manifestHash: expected.manifestHash, packetHash: expected.packetHash,
  sourceInventoryHash: expected.sourceInventoryHash, readiness, awsCalls: 0, awsWrites: 0}, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({status: 'PASS_LOCAL_AUTHORITY', label, approvalPath, readinessPath, authorityPath,
  readinessExpiresAt: readiness.expiresAt, groupHash, awsCalls: 0, awsWrites: 0}, null, 2));
