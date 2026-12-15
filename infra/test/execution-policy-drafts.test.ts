import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const addition = read('../docs/aws/step14b-cfn-execution-additions.json');
const baseline = read('policies/cloudformation-execution-dev.json');
const contract = read('review/execution-permission-contract.json');
const list = (v: string | string[]): string[] => Array.isArray(v) ? v : [v];

test('temporary SG repair grants creation only and expires in reviewed region', () => {
  const p = read('../docs/aws/step14b-temporary-sg-create-policy.json');
  assert.equal(p.Statement.length, 1);
  const s = p.Statement[0];
  assert.equal(s.Action, 'ec2:CreateSecurityGroup');
  assert.equal(s.Resource, 'arn:aws:ec2:us-east-1:ACCOUNT_ID:security-group/*');
  assert.deepEqual(s.Condition, { StringEquals: { 'aws:RequestedRegion': 'us-east-1' },
    DateLessThan: { 'aws:CurrentTime': '2026-09-14T00:00:00Z' } });
});

test('temporary cleanup targets exactly six failed log groups and one worker repository', () => {
  const p = read('../docs/aws/step14b-temporary-empty-retained-cleanup-policy.json');
  assert.equal(p.Statement.length, 2);
  const [logs, ecr] = p.Statement;
  assert.equal(logs.Action, 'logs:DeleteLogGroup');
  assert.deepEqual(logs.Resource, ['execution-coordinator', 'execution-launcher',
    'execution-reconciler', 'execution-smoke-workflow', 'execution-watchdog', 'workers']
    .map(n => `arn:aws:logs:us-east-1:ACCOUNT_ID:log-group:/adaptive-rho/dev/${n}:*`));
  assert.equal(ecr.Action, 'ecr:DeleteRepository');
  assert.equal(ecr.Resource, 'arn:aws:ecr:us-east-1:ACCOUNT_ID:repository/adaptive-rho-dev-workers');
  for (const s of p.Statement) {
    assert.equal(s.Condition.StringEquals['aws:RequestedRegion'], 'us-east-1');
    assert.equal(s.Condition.DateLessThan['aws:CurrentTime'], '2026-09-14T00:00:00Z');
  }
});

test('CFN role can validate subnet parameter metadata only in approved region', () => {
  const grant = addition.Statement.find((s: any) => s.Sid === 'InspectSubnetsForExecutionStackParameters');
  assert.deepEqual(grant.Action, ['ec2:DescribeSubnets', 'ec2:DescribeVpcs']);
  assert.equal(grant.Resource, '*');
  assert.equal(grant.Condition.StringEquals['aws:RequestedRegion'], 'us-east-1');
});

test('smoke operations exclude direct launches and constrain data and emergency targets', () => {
  const policy = read('../docs/aws/step14b-smoke-operations.json');
  const actions = policy.Statement.flatMap((s: any) => list(s.Action));
  for (const action of actions) {
    assert.ok(!action.includes('*'));
    assert.ok(!action.startsWith('iam:'));
    assert.ok(!['ecs:RunTask', 'ecs:StartTask', 'dynamodb:Scan', 's3:DeleteObject'].includes(action));
  }
  for (const s of policy.Statement) {
    assert.ok(!list(s.Resource).includes('*'));
    if (list(s.Action).some(a => a.startsWith('dynamodb:'))) {
      assert.equal(s.Condition.Null['dynamodb:LeadingKeys'], 'false');
      assert.ok(s.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'].every((k: string) => !k.includes('*')));
    }
    if (list(s.Action).includes('lambda:PutFunctionConcurrency')) {
      assert.ok(list(s.Resource).every(r => /execution-(coordinator|reconciler)$/.test(r)));
    }
  }
  assert.ok(JSON.stringify(policy).replaceAll('ACCOUNT_ID', '000000000000').length < 6144);
});

test('publisher draft covers contract only in one regional worker repository', () => {
  const publisher = read('../docs/aws/step14b-worker-image-publisher.json');
  const actions = publisher.Statement.flatMap((s: any) => list(s.Action));
  assert.deepEqual([...actions].sort(), [...contract.separate_roles.publisher.actions].sort());
  for (const statement of publisher.Statement) {
    assert.equal(statement.Effect, 'Allow');
    assert.equal(statement.Condition.StringEquals['aws:RequestedRegion'], 'us-east-1');
    assert.equal(statement.Resource, list(statement.Action).includes('ecr:GetAuthorizationToken')
      ? '*' : 'arn:aws:ecr:us-east-1:ACCOUNT_ID:repository/adaptive-rho-dev-workers');
  }
});

test('CFN additions and baseline cover all offline handler actions', () => {
  const actions = new Set<string>([...baseline.Statement, ...addition.Statement]
    .flatMap(s => list(s.Action)));
  for (const [resource, handler] of Object.entries(contract.resource_handlers) as [string, {actions: string[]}][]) {
    for (const action of handler.actions) assert.ok(actions.has(action), `${resource}: ${action}`);
  }
});

test('CFN draft does not grant task starts, image publishing or broad SNS', () => {
  const forbidden = new Set(['ecs:RunTask', 'ecs:StartTask', 'ecr:PutImage',
    'iam:CreateServiceLinkedRole', 'iam:CreateUser', 'iam:CreateAccessKey']);
  for (const statement of addition.Statement) {
    const actions = list(statement.Action);
    for (const action of actions) {
      assert.ok(!action.includes('*'));
      assert.ok(!forbidden.has(action));
    }
    if (actions.some(a => a.startsWith('sns:'))) {
      assert.deepEqual(list(statement.Resource),
        ['arn:aws:sns:us-east-1:ACCOUNT_ID:adaptive-rho-dev-execution-emergency']);
    }
  }
});

test('ECS deregistration exception is region bounded and unique', () => {
  const statements = addition.Statement.filter((s: any) => list(s.Action).includes('ecs:DeregisterTaskDefinition'));
  assert.equal(statements.length, 1);
  assert.equal(statements[0].Resource, '*');
  assert.equal(statements[0].Condition.StringEquals['aws:RequestedRegion'], 'us-east-1');
});

test('subscription and security group drafts preserve approved constraints', () => {
  const subscription = addition.Statement.find((s: any) => s.Sid === 'SubscribeApprovedEmergencyEmail');
  assert.deepEqual(subscription.Condition.StringEquals,
    { 'sns:Protocol': 'email', 'sns:Endpoint': 'NOTIFICATION_EMAIL' });
  const vpc = addition.Statement.find((s: any) => s.Sid === 'CreateGroupOnlyInReviewedVpc');
  assert.equal(vpc.Resource, 'arn:aws:ec2:us-east-1:ACCOUNT_ID:vpc/VPC_ID');
  const group = addition.Statement.find((s: any) => s.Sid === 'MaintainOnlyExecutionStackGroup');
  assert.equal(group.Condition.StringEquals['aws:ResourceTag/aws:cloudformation:stack-name'],
    'AdaptiveRhoPlatform-dev-ExecutionPlane');
});
