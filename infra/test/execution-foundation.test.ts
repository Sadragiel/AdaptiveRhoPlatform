import assert from 'node:assert/strict';
import test from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ExecutionFoundationStack } from '../lib/execution-foundation-stack.js';

function template() { return Template.fromStack(new ExecutionFoundationStack(new App(), 'OfflineExecutionFoundation', {
  env: { account: '000000000000', region: 'us-east-1' }
})); }
test('offline foundation imports VPC, retains immutable images and never starts compute', () => {
  const t = template();
  for (const type of ['AWS::EC2::VPC', 'AWS::EC2::NatGateway', 'AWS::ECS::Service',
    'AWS::ECS::TaskDefinition', 'AWS::Lambda::Function', 'AWS::EC2::Instance']) t.resourceCountIs(type, 0);
  t.resourceCountIs('AWS::ECS::Cluster', 1);
  t.resourceCountIs('AWS::ECR::Repository', 1);
  t.hasResourceProperties('AWS::ECR::Repository', { ImageTagMutability: 'IMMUTABLE',
    EncryptionConfiguration: { EncryptionType: 'AES256' } });
  t.hasResourceProperties('AWS::EC2::SecurityGroup', { VpcId: { Ref: 'ExistingVpcId' },
    SecurityGroupIngress: [], SecurityGroupEgress: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443,
      CidrIp: '0.0.0.0/0', Description: 'AWS HTTPS APIs and image pull' }] });
  const resources = Object.values(t.toJSON().Resources) as any[];
  assert.equal(resources.find(r => r.Type === 'AWS::ECR::Repository').DeletionPolicy, 'Retain');
  assert.equal(resources.find(r => r.Type === 'AWS::Logs::LogGroup').Properties.RetentionInDays, 14);
});
test('image execution role cannot run tasks, push images or read research artifacts', () => {
  const resources = Object.values(template().toJSON().Resources) as any[];
  const role = resources.find(r => r.Type === 'AWS::IAM::Role');
  const statements = role.Properties.Policies[0].PolicyDocument.Statement as any[];
  const actions = statements.flatMap(s => Array.isArray(s.Action) ? s.Action : [s.Action]);
  assert.deepEqual(actions.sort(), ['ecr:GetAuthorizationToken', 'ecr:BatchCheckLayerAvailability',
    'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage', 'logs:CreateLogStream', 'logs:PutLogEvents'].sort());
  assert.equal(statements.filter(s => s.Resource === '*').length, 1);
  assert.throws(() => new ExecutionFoundationStack(new App(), 'WrongRegion', {
    env: { account: '000000000000', region: 'eu-central-1' }
  }), /execution region/);
});
