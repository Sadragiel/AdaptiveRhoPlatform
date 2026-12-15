import assert from 'node:assert/strict';
import { contentHash } from './cloud-worker-contract.js';
import { assertResearchFastPathTemplateQuota, retainedScientificVersionFunctionName } from './research-fast-path-template-quota.js';

type Resource = {
  Type: string;
  DeletionPolicy?: string;
  UpdateReplacePolicy?: string;
  Properties?: { FunctionName?: unknown; CodeSha256?: string };
};
type Template = { Resources: Record<string, Resource> };
interface StackVersion { logicalId: string; arn: string; status: string; }

const familyPattern = /^ScientificV2Campaign(?:Validator|Finalizer|Controller|Observer|Dispatcher)Version[a-f0-9]+$/;
const acceptableStatus = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE']);
const hash = (v: unknown) => contentHash(Buffer.from(JSON.stringify(v)));

// Conservative inventory preview before the actual staged templates exist.
// The exact plan counts resources from those templates, including unchanged
// logical IDs for workflow versions that replace physical resources.
export const pilotNewExecutionVersions = Object.freeze([
  'validator', 'finalizer', 'companion', 'controller', 'observer', 'dispatcher',
  'observer-workflow', 'launch-workflow', 'watchdog',
]);

function hasQualifiedArn(text: string, arn: string): boolean {
  const escaped = arn.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return new RegExp(escaped + '(?![0-9])').test(text);
}

export function planScientificPilotRetainV2(input: {
  account: string;
  expectedTemplateHash: string;
  execution: Template;
  control: unknown;
  liveRuntimeReferences: readonly unknown[];
  stackVersions: readonly StackVersion[];
  stagedExecutionTemplates?: readonly Template[];
}) {
  const {account, execution, control, liveRuntimeReferences, stackVersions} = input;
  assert.match(account, /^\d{12}$/);
  assert.equal(hash(execution), input.expectedTemplateHash, 'ExecutionPlane baseline drift');
  const before = assertResearchFastPathTemplateQuota(execution);
  const staged = input.stagedExecutionTemplates;
  if (staged) assert(staged.length > 0, 'no staged ExecutionPlane templates to count');
  const baselineLogicalIds = new Set(Object.keys(execution.Resources));
  const stagedLogicalIds = staged?.map(template => {
    assert(template.Resources && typeof template.Resources === 'object' && !Array.isArray(template.Resources),
      'staged ExecutionPlane resources missing');
    const ids = Object.keys(template.Resources);
    for (const id of baselineLogicalIds)
      assert(Object.hasOwn(template.Resources, id), 'staged template already removes an ExecutionPlane resource');
    return ids;
  });
  const plannedVersionAdditions = stagedLogicalIds
    ? [...new Set(stagedLogicalIds.flat().filter(id => !baselineLogicalIds.has(id)))].sort()
    : [...pilotNewExecutionVersions];
  const peak = stagedLogicalIds
    ? Math.max(before, ...stagedLogicalIds.map(ids => ids.length))
    : before + plannedVersionAdditions.length;
  const need = Math.max(0, peak - 500);
  const explicit = JSON.stringify([execution, control, liveRuntimeReferences, staged]);
  const inventory = new Map<string, StackVersion>();
  const arnNumbers = new Map<string, number>();
  const seen = new Set<string>();

  for (const row of stackVersions) {
    if (!familyPattern.test(row.logicalId) || !acceptableStatus.has(row.status)) continue;
    const resource = execution.Resources[row.logicalId];
    if (!resource || resource.Type !== 'AWS::Lambda::Version') continue;
    const family = retainedScientificVersionFunctionName(row.logicalId);
    const expected = new RegExp('^arn:aws:lambda:us-east-1:' + account + ':function:' + family + ':([1-9][0-9]{0,8})$');
    const physical = expected.exec(row.arn);
    assert(physical, 'physical Lambda version does not match logical family');
    assert(!inventory.has(row.logicalId) && !seen.has(row.arn), 'ambiguous retained physical version');
    seen.add(row.arn);
    inventory.set(row.logicalId, row);
    arnNumbers.set(family, Math.max(arnNumbers.get(family) ?? 0, Number(physical[1])));
  }
  // Look at every other resource, template-wide metadata, both planes and the
  // live workflow/schedule references. Exclude the newest of each family, even
  // if the runtime inventory arrived before the new qualified binding.
  const selected: StackVersion[] = [];
  const sorted = [...inventory.values()].sort((a, b) => Number(a.arn.split(':').at(-1)) - Number(b.arn.split(':').at(-1))
    || a.logicalId.localeCompare(b.logicalId));
  for (const row of sorted) {
    if (selected.length === need) break;
    const r = execution.Resources[row.logicalId];
    if (r.DeletionPolicy !== 'Retain' || r.UpdateReplacePolicy !== 'Retain') continue;
    const qualified = Number(row.arn.split(':').at(-1)), family = retainedScientificVersionFunctionName(row.logicalId);
    if (qualified + 4 >= arnNumbers.get(family)!) continue;
    if (hasQualifiedArn(explicit, row.arn)) continue;
    const other = structuredClone(execution);
    delete other.Resources[row.logicalId];
    const otherStages = staged?.map(template => {
      const copy = structuredClone(template);
      delete copy.Resources[row.logicalId];
      return copy;
    });
    if (staged?.some(template => hash(template.Resources[row.logicalId]) !== hash(r))) continue;
    if (JSON.stringify([other, control, liveRuntimeReferences, otherStages]).includes(row.logicalId)) continue;
    selected.push(row);
  }
  assert.equal(selected.length, need, 'insufficient unreferenced Retain-only Lambda versions');
  const target = structuredClone(execution);
  const removals = selected.map(row => {
    const resource = target.Resources[row.logicalId];
    delete target.Resources[row.logicalId];
    return { logicalId: row.logicalId, arn: row.arn, resourceHash: hash(resource),
      expectedCodeSha256: resource.Properties?.CodeSha256, policyAction: 'Retain' as const };
  });
  const stagedTargets = staged?.map(template => {
    const projected = structuredClone(template);
    for (const {logicalId} of removals) delete projected.Resources[logicalId];
    return {template: projected, resourceCount: assertResearchFastPathTemplateQuota(projected), sha256: hash(projected)};
  });
  const highestProjectedCount = stagedTargets
    ? Math.max(assertResearchFastPathTemplateQuota(target), ...stagedTargets.map(stage => stage.resourceCount))
    : assertResearchFastPathTemplateQuota(target, plannedVersionAdditions.length);
  return { before, after: Object.keys(target.Resources).length, target,
    baselineHash: input.expectedTemplateHash, afterHash: hash(target), removals, plannedVersionAdditions,
    stagedTargets, highestProjectedCount, deploymentAuthorized: false as const };
}

type Planned = ReturnType<typeof planScientificPilotRetainV2>;
type CodeReceipt = { arn: string; codeSha256: string; version: string };
export function verifyScientificPilotRetainedCodeV2(plan: Pick<Planned,'removals'>, receipts: readonly CodeReceipt[]) {
  assert.equal(receipts.length, plan.removals.length);
  assert.equal(new Set(receipts.map(r => r.arn)).size, receipts.length);
  return plan.removals.map(row => {
    const observed = receipts.find(r => r.arn === row.arn);
    assert(observed, 'retained physical version receipt missing');
    assert.equal(observed.version, row.arn.split(':').at(-1));
    assert.match(observed.codeSha256, /^(?:[a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/);
    if (row.expectedCodeSha256 !== undefined)
      assert.equal(observed.codeSha256, row.expectedCodeSha256, 'retained version code drift');
    return { ...row, codeSha256: observed.codeSha256 };
  });
}

type ChangeView = {
  ChangeSetId: string; Status: string; ExecutionStatus: string; NextToken?: string;
  Changes: Array<{Type: string; ResourceChange: {
    Action: string; ResourceType: string; LogicalResourceId: string;
    PhysicalResourceId: string; PolicyAction?: string;
  }}>;
};
export function reviewScientificPilotRetainViewsV2(plan: Pick<Planned,'afterHash'|'removals'>, changeSetId: string, proposed: Template,
  standard: ChangeView, detailed: ChangeView) {
  assert.equal(hash(proposed), plan.afterHash, 'Retain changes do not match projected template');
  const rows = [...plan.removals].sort((a, b) => a.logicalId.localeCompare(b.logicalId));
  for (const view of [standard, detailed]) {
    assert.equal(view.ChangeSetId, changeSetId);
    assert.equal(view.Status, 'CREATE_COMPLETE');
    assert.equal(view.ExecutionStatus, 'AVAILABLE');
    assert.equal(view.NextToken, undefined);
    assert.equal(view.Changes.length, rows.length);
    const changes = [...view.Changes].sort((a, b) => a.ResourceChange.LogicalResourceId.localeCompare(b.ResourceChange.LogicalResourceId));
    for (const [i, change] of changes.entries()) {
      const r = change.ResourceChange;
      assert.equal(change.Type, 'Resource');
      assert.equal(r.LogicalResourceId, rows[i].logicalId);
      assert.equal(r.PhysicalResourceId, rows[i].arn);
      assert.equal(r.ResourceType, 'AWS::Lambda::Version');
      assert.equal(r.Action, 'Remove');
      assert.equal(r.PolicyAction, 'Retain');
    }
  }
  return { projectedHash: plan.afterHash, standardHash: hash(standard), detailedHash: hash(detailed),
    removedLogicalIds: rows.map(r => r.logicalId) };
}
