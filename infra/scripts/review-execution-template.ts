import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
const [templatePath, outputPath] = process.argv.slice(2);
if (!templatePath || !outputPath) throw new Error('template and new report path required');
const raw = readFileSync(templatePath), template = JSON.parse(raw.toString());
const contract = JSON.parse(readFileSync(resolve('review/execution-permission-contract.json'), 'utf8'));
const resources = Object.entries(template.Resources) as [string, any][];
const counts: Record<string, number> = {};
const runtimePolicies: unknown[] = [];
for (const [id, resource] of resources) {
  assert.ok(contract.resource_handlers[resource.Type], `unreviewed resource type ${resource.Type}`);
  counts[resource.Type] = (counts[resource.Type] ?? 0) + 1;
  for (const action of contract.resource_handlers[resource.Type].actions) assert.ok(!action.includes('*'));
  if (resource.Type === 'AWS::IAM::Policy') runtimePolicies.push({ logical_id: id, ...resource.Properties });
  if (resource.Type === 'AWS::IAM::Role') {
    assert.ok(resource.Properties.RoleName.startsWith('adaptive-rho-dev-'));
    if (resource.Properties.Policies) runtimePolicies.push({ logical_id: id, role_name: resource.Properties.RoleName,
      policies: resource.Properties.Policies });
  }
}
assert.equal(counts['AWS::ECS::Service'] ?? 0, 0); assert.equal(counts['AWS::EC2::NatGateway'] ?? 0, 0);
assert.equal(counts['AWS::ECS::TaskDefinition'], 1); assert.equal(counts['AWS::Lambda::Function'], 4);
assert.equal(counts['AWS::IAM::Role'], 7); assert.equal(counts['AWS::SQS::Queue'], 2);
const task = resources.find(([, r]) => r.Type === 'AWS::ECS::TaskDefinition')![1].Properties;
assert.deepEqual(task.ContainerDefinitions[0].Command, ['--partition']);
assert.equal(task.ContainerDefinitions[0].ReadonlyRootFilesystem, true);
const report = { schema_version: '14A.1', status: 'OFFLINE_REVIEW_PASSED_NOT_LIVE_IAM_VALIDATION',
  template_sha256: contentHash(raw), resources: counts, resource_count: resources.length,
  parameters: Object.keys(template.Parameters), resource_inventory: resources.map(([logical_id, r]) => ({ logical_id,
    type: r.Type, properties: r.Properties, deletion_policy: r.DeletionPolicy ?? 'Delete', update_replace_policy: r.UpdateReplacePolicy ?? 'Delete' })),
  runtime_policies: runtimePolicies, permission_contract: contract, aws_calls: false };
writeFileSync(outputPath, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(`EXECUTION_TEMPLATE_REVIEWED ${report.template_sha256} ${resources.length} resources`);
