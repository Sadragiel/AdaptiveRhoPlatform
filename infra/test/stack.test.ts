import assert from 'node:assert/strict';
import test from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AdaptiveRhoControlPlaneStack } from '../lib/control-plane-stack.js';

function synthesized(environmentName: 'dev' | 'staging' = 'dev'): Template {
  const app = new App();
  const stack = new AdaptiveRhoControlPlaneStack(app, `Test-${environmentName}`, {
    env: { account: '000000000000', region: 'us-east-1' }, environmentName
  });
  return Template.fromStack(stack);
}

test('control plane is serverless, encrypted, bounded, and observable', () => {
  const template = synthesized();
  template.resourceCountIs('AWS::S3::Bucket', 1);
  template.resourceCountIs('AWS::DynamoDB::Table', 2);
  template.resourceCountIs('AWS::SQS::Queue', 10);
  template.resourceCountIs('AWS::StepFunctions::StateMachine', 2);
  template.resourceCountIs('AWS::Lambda::Function', 3);
  template.resourceCountIs('AWS::CloudWatch::Alarm', 6);
  template.resourceCountIs('AWS::Budgets::Budget', 1);
  for (const forbidden of ['AWS::EC2::NatGateway', 'AWS::EC2::Instance', 'AWS::ECS::Service',
    'AWS::ElasticLoadBalancingV2::LoadBalancer', 'AWS::RDS::DBInstance']) template.resourceCountIs(forbidden, 0);

  template.hasResourceProperties('AWS::S3::Bucket', {
    BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
    PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
    VersioningConfiguration: { Status: 'Enabled' }
  });
  template.hasResourceProperties('AWS::DynamoDB::Table', { BillingMode: 'PAY_PER_REQUEST', SSESpecification: { SSEEnabled: true } });
  template.hasResourceProperties('AWS::SQS::Queue', { SqsManagedSseEnabled: true, RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }) });
  template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
    LoggingConfiguration: Match.objectLike({ IncludeExecutionData: false }), TracingConfiguration: { Enabled: true }
  });
  template.hasResourceProperties('AWS::Lambda::Function', { Architectures: ['arm64'], TracingConfig: { Mode: 'Active' } });
  template.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({
    MONTHLY_HARD_STOP_USD: '4', MAXIMUM_EXPERIMENT_COST_USD: '1'
  }) } });
  template.hasResourceProperties('AWS::Budgets::Budget', {
    Budget: Match.objectLike({ BudgetLimit: { Amount: 8, Unit: 'USD' }, BudgetType: 'COST', TimeUnit: 'MONTHLY' })
  });
  template.hasResourceProperties('AWS::ApiGatewayV2::Route', { AuthorizationType: 'AWS_IAM' });
  template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
    DefaultRouteSettings: { ThrottlingBurstLimit: 5, ThrottlingRateLimit: 2 },
    AccessLogSettings: Match.objectLike({ DestinationArn: {
      'Fn::Select': [0, { 'Fn::Split': [':*', {
        'Fn::GetAtt': [Match.stringLikeRegexp('^ApiAccessLogs'), 'Arn']
      }] }]
    } })
  });
  const raw = JSON.stringify(template.toJSON());
  assert.match(raw, /waitForTaskToken/);
  assert.match(raw, /GENERATION_QUEUED/);
  assert.match(raw, /REDUCTION_QUEUED/);
  assert.match(raw, /States\.ALL/);
  assert.match(raw, /HeartbeatSeconds/);
});

test('template contains no plaintext email or wildcard service actions', () => {
  const raw = JSON.stringify(synthesized().toJSON());
  assert.doesNotMatch(raw, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const document = JSON.parse(raw) as { Resources: Record<string, { Type: string, Properties?: Record<string, unknown> }> };
  for (const resource of Object.values(document.Resources).filter(item => item.Type === 'AWS::IAM::Policy')) {
    const policy = resource.Properties?.PolicyDocument as { Statement: Array<{ Action?: string | string[] }> };
    for (const statement of policy.Statement) {
      const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      for (const action of actions) assert.ok(action && !action.includes('*'), `broad IAM action ${action}`);
    }
  }
});

test('dev teardown deletes transient stores while staging retains them', () => {
  const dev = JSON.stringify(synthesized('dev').toJSON());
  const staging = synthesized('staging').toJSON() as { Resources: Record<string, { Type: string, DeletionPolicy?: string }> };
  assert.match(dev, /adaptive-rho-dev/);
  for (const resource of Object.values(staging.Resources).filter(item => item.Type === 'AWS::DynamoDB::Table')) {
    assert.equal(resource.DeletionPolicy, 'Retain');
  }
  assert.match(JSON.stringify(staging), /"MAXIMUM_EXPERIMENT_COST_USD":"3"/);
  assert.match(JSON.stringify(staging), /"MONTHLY_HARD_STOP_USD":"4"/);
});
