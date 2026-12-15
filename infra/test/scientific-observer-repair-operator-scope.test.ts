import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, join} from 'node:path';

const root = resolve(__dirname, '../..');
const dir = join(root, 'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266');
const load = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const before = load(join(dir, 'operator/policy-scope-87e2dba1-afce-4aa2-8d6f-aa9d75cb4e2b.json')).version.PolicyVersion.Document;
const proposed = load(join(root, 'docs/aws/step14b-observer-repair-operator-policy.proposed.json'));
const scope = load(join(dir, 'deployment/scope.json'));

test('observer repair operator proposal only rebinds the campaign and existing cutoffs', () => {
  const expected = JSON.parse(JSON.stringify(before)
    .replaceAll('v2-10cccdf1c1d745549aefe8e6aacc9d56', 'v2-74484543a86f468d9a9264ac4884a266')
    .replaceAll('2026-09-16T16:21:20Z', '2026-09-16T18:13:46Z'));
  assert.deepEqual(proposed, expected);
  for (let i = 0; i < before.Statement.length; i++) {
    assert.deepEqual(proposed.Statement[i].Action, before.Statement[i].Action);
    assert.deepEqual(proposed.Statement[i].Resource, before.Statement[i].Resource);
  }
  assert.deepEqual(proposed.Statement.at(-1), before.Statement.at(-1));
  assert(!JSON.stringify(proposed).includes('v2-*'));
});

test('operator proposal retains two-hour deadline headroom and fits managed policy quota', () => {
  const cutoffs = proposed.Statement.filter((s: any) => s.Condition?.DateLessThan)
    .map((s: any) => s.Condition.DateLessThan['aws:CurrentTime']);
  assert.equal(cutoffs.length, 3);
  for (const cutoff of cutoffs) assert.equal(Date.parse(cutoff) / 1000, scope.deadline - 7200);
  assert.equal(JSON.stringify(proposed).replaceAll('<ACCOUNT_ID>', '000000000000').length, 3714);
  const proposal = load(join(dir, 'operator/operator-policy-proposal.json'));
  assert.equal(proposal.applied, false);
  assert.equal(proposal.launchAuthorized, false);
});

test('frozen operator packet uses verified new deployment and unchanged cost envelope', () => {
  const packet = load(join(dir, 'operator/packet.redacted.json'));
  assert.equal(packet.plan.budget.launch.campaignId, 'v2-74484543a86f468d9a9264ac4884a266');
  assert.equal(packet.plan.budget.launch.deadline, scope.deadline);
  for (const plane of ['ExecutionPlane', 'ControlPlane']) {
    const receipt = load(join(dir, 'deployment', plane + '-verified.json'));
    assert.equal(receipt.status, 'UPDATE_COMPLETE');
    assert.equal(receipt.runtimeInvoked, false);
    assert.equal(packet.deployment.templates[plane], receipt.templateHash);
    assert.equal(receipt.templateHash, scope.reviews[plane].templateHash);
  }
  for (const kind of ['validator', 'finalizer', 'observer', 'dispatcher', 'controller']) {
    assert(packet.deployment.functions.some((f: any) => f.FunctionArn === scope.plannedVersions[kind]));
  }
  assert.equal(packet.cost.estimatedMicroUsd, 823136);
  assert.equal(packet.cost.reservedMicroUsd, 973440);
  assert.equal(packet.cost.budgetEvidenceMaximumAgeSeconds, 43200);
  assert.equal(packet.cost.launchAuthorized, false);
  assert.equal(load(join(dir, 'operator/receipt-sources.json')).separateRunApprovalRequired, true);
});
