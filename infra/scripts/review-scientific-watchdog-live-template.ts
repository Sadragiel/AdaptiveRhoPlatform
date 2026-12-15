import { execFileSync } from 'node:child_process';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
import { createHash } from 'node:crypto';

// Read-only AWS call. Report structural paths, never template values, tokens,
// physical resource IDs, account IDs or parameter values. Does not create a change set.
const response = JSON.parse(execFileSync('aws', ['cloudformation', 'get-template',
  '--stack-name', 'AdaptiveRhoPlatform-dev-ExecutionPlane', '--template-stage', 'Original',
  '--profile', 'adaptive-rho-deploy', '--region', 'us-east-1', '--output', 'json'],
  { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
const live = typeof response.TemplateBody === 'string' ? JSON.parse(response.TemplateBody) : response.TemplateBody;
if (!live?.Resources) throw new Error('invalid live template');
const local = Template.fromStack(new ExecutionPlaneStack(new App(), 'AdaptiveRhoPlatform-dev-ExecutionPlane', {
  env: { region: 'us-east-1' }, scientificWatchdogV2: true })).toJSON();
function paths(a: any, b: any, prefix = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return [prefix];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => paths(a[k], b[k], prefix ? `${prefix}.${k}` : k));
}
const changes = [...new Set([...Object.keys(live.Resources), ...Object.keys(local.Resources)])].flatMap(id => {
  const differences = paths(live.Resources[id], local.Resources[id]);
  return differences.length ? [{ id, type: local.Resources[id]?.Type ?? live.Resources[id].Type,
    operation: !live.Resources[id] ? 'ADD' : !local.Resources[id] ? 'DELETE' : 'MODIFY', paths: differences }] : [];
});
console.log(JSON.stringify({ readOnly: true, changes, parameters: paths(live.Parameters, local.Parameters),
  outputs: paths(live.Outputs, local.Outputs), notACloudFormationChangeSet: true }, null, 2));
const policyId = 'WatchdogRoleDefaultPolicy9C5B5B24', functionId = 'Watchdog5D8A444B';
const originalPolicy = structuredClone(local.Resources[policyId]);
const list = originalPolicy.Properties.PolicyDocument.Statement;
const added = list.findIndex((s: any) => s.Sid === 'ScientificCampaignWatchdogWrites');
if (added < 0) throw new Error('scientific watchdog policy addition missing');
list.splice(added, 1);
if (paths(live.Resources[policyId], originalPolicy).length) throw new Error('unexpected existing watchdog policy drift');
const projected = structuredClone(live);
for (const id of [policyId, functionId]) projected.Resources[id] = local.Resources[id];
const projectedChanges = paths(live, projected);
if (projectedChanges.some(p => !p.startsWith(`Resources.${policyId}.`) && !p.startsWith(`Resources.${functionId}.`)))
  throw new Error('watchdog projection escaped scope');
const hash = (v: unknown) => 'sha256:' + createHash('sha256').update(JSON.stringify(v)).digest('hex');
console.log(JSON.stringify({ proposalOnly: true, liveTemplateHash: hash(live),
  projectedTemplateHash: hash(projected), projectedChanges,
  preservedOtherResources: true, cloudWrites: 0, requiresSeparateApproval: true }, null, 2));
