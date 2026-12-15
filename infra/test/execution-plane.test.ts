import assert from 'node:assert/strict';
import test from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
test('execution stack has a pinned ephemeral task and independent scheduled watchdog without NAT or service', () => {
  const app = new App(); const stack = new ExecutionPlaneStack(app, 'ExecutionTest', { env: { account: '000000000000', region: 'us-east-1' } });
  const template = Template.fromStack(stack).toJSON();
  const resources = Object.values(template.Resources) as any[];
  assert.equal(resources.filter(r => r.Type === 'AWS::ECS::TaskDefinition').length, 1);
  assert.equal(resources.filter(r => r.Type === 'AWS::Lambda::Function').length, 4);
  for (const type of ['AWS::EC2::NatGateway', 'AWS::ECS::Service', 'AWS::ElasticLoadBalancingV2::LoadBalancer', 'Custom::LogRetention'])
    assert.equal(resources.filter(r => r.Type === type).length, 0);
  const task = resources.find(r => r.Type === 'AWS::ECS::TaskDefinition').Properties;
  assert.equal(task.Cpu, '1024'); assert.equal(task.Memory, '2048');
  assert.equal(task.ContainerDefinitions[0].ReadonlyRootFilesystem, true);
  assert.equal(task.ContainerDefinitions[0].User, '65532:65532');
  assert.deepEqual(task.ContainerDefinitions[0].Command, ['--partition']);
  const policies = resources.filter(r => r.Type === 'AWS::IAM::Policy');
  for (const kind of ['Watchdog', 'Launcher', 'Coordinator', 'Reconciler']) {
    const policy = policies.find(r => JSON.stringify(r.Properties.Roles).includes(`${kind}Role`));
    assert.ok(policy, `${kind} has a runtime policy`);
    const logging = policy.Properties.PolicyDocument.Statement.filter((s: any) =>
      (Array.isArray(s.Action) ? s.Action : [s.Action]).some((a: string) => a.startsWith('logs:') || a === '*'));
    assert.equal(logging.length, 1, `${kind} has exactly one narrow logging grant`);
    assert.deepEqual(logging[0], {
      Action: ['logs:CreateLogStream', 'logs:PutLogEvents'], Effect: 'Allow',
      Resource: { 'Fn::Join': ['', ['arn:aws:logs:us-east-1:', { Ref: 'AWS::AccountId' },
        `:log-group:/adaptive-rho/dev/execution-${kind.toLowerCase()}:log-stream:*`]] }
    });
  }
  for (const policy of policies) for (const statement of policy.Properties.PolicyDocument.Statement) {
    const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
    if (actions.includes('ecs:DescribeTaskDefinition')) {
      assert.equal(statement.Resource, '*', 'AWS does not support resource-level DescribeTaskDefinition');
      assert.equal(statement.Condition.StringEquals['aws:RequestedRegion'], 'us-east-1');
      assert.ok(!actions.includes('ecs:RunTask'));
    }
  }
  const watchdogPolicy = policies.find(r => JSON.stringify(r.Properties.Roles).includes('Watchdog'));
  assert.ok(watchdogPolicy);
  for (const action of ['ecs:RunTask', 's3:GetObject', 'states:SendTaskSuccess', 'iam:PassRole'])
    assert.ok(!JSON.stringify(watchdogPolicy).includes(action), `watchdog must not need ${action}`);
  const workerPolicy = policies.find(r => JSON.stringify(r.Properties.Roles).includes('WorkerRole'));
  assert.ok(workerPolicy);
  for (const action of ['states:SendTask', 'sqs:ReceiveMessage']) assert.ok(!JSON.stringify(workerPolicy).includes(action));
  assert.equal(resources.filter(r => r.Type === 'AWS::Lambda::EventSourceMapping').length, 1);
  assert.equal(resources.filter(r => r.Type === 'AWS::Events::Rule').length, 2);
  assert.equal(resources.filter(r => r.Type === 'AWS::SQS::Queue').length, 2);
  assert.equal(resources.filter(r => r.Type === 'AWS::StepFunctions::StateMachine').length, 1);
  const source = resources.find(r => r.Type === 'AWS::Lambda::EventSourceMapping');
  assert.ok(JSON.stringify(source).includes('ExecutionSmokeQueue'));
  assert.ok(JSON.stringify(task.ContainerDefinitions[0].Image).includes('ApprovedImageDigest'));
  assert.equal(resources.find(r => r.Type === 'AWS::Events::Rule').Properties.ScheduleExpression, 'rate(1 minute)');
  const serialized = JSON.stringify(template);
  assert.ok(!serialized.includes('dynamodb:TransactWriteItems'));
  assert.ok(serialized.includes('dynamodb:ConditionCheckItem'));
  assert.ok(serialized.includes('ecs:CreateAction'));
  assert.equal(template.Parameters.EmergencyNotificationEmail.NoEcho, true);
});
