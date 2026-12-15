import assert from 'node:assert/strict';
import test from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { DeliveryProbeStack } from '../lib/delivery-probe-stack.js';
test('probe is isolated, bounded and time-scoped without compute or workflow permissions', () => {
  const experimentId = 'step14b-delivery-20990101-local001';
  const stack = new DeliveryProbeStack(new App(), 'LocalProbe', { env: { account: '000000000000', region: 'us-east-1' },
    plan: { version: '14B.delivery.1', experimentId, configurationHash: `sha256:${'a'.repeat(64)}`,
      imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 4070908800 } });
  const t = Template.fromStack(stack); t.resourceCountIs('AWS::Lambda::Function', 1);
  t.hasResourceProperties('AWS::Lambda::Function', { ReservedConcurrentExecutions: 1, Timeout: 60, MemorySize: 256 });
  for (const type of ['AWS::Lambda::Url', 'AWS::Lambda::EventSourceMapping', 'AWS::Events::Rule', 'AWS::ECS::TaskDefinition',
    'AWS::ECS::Service', 'AWS::SQS::Queue', 'AWS::DynamoDB::Table']) t.resourceCountIs(type, 0);
  const policies = t.findResources('AWS::IAM::Policy');
  const statements = Object.values(policies).flatMap((p: any) => p.Properties.PolicyDocument.Statement);
  const allowed = new Set(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'sqs:SendMessage', 'logs:CreateLogStream', 'logs:PutLogEvents']);
  for (const s of statements) {
    const actions: string[] = [s.Action].flat(); assert.ok(actions.every(a => allowed.has(a)));
    if (actions.some(a => !a.startsWith('logs:'))) assert.ok(s.Condition.DateLessThan['aws:CurrentTime']);
    assert.ok(![s.Resource].flat().includes('*'));
    if (actions.some(a => a.startsWith('dynamodb:'))) {
      const keys = s.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'];
      assert.ok(keys.every((k: string) => k.endsWith(experimentId) && !k.includes('*')));
      if (actions.includes('dynamodb:PutItem')) assert.deepEqual(keys, [`PROBE#${experimentId}`]);
    }
  }
});
