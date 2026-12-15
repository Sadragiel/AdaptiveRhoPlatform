import assert from 'node:assert/strict';
import test from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
import { DeliveryProbeStack } from '../lib/delivery-probe-stack.js';
import { executionSmokeQueueUrl, isExecutionSmokeQueueUrl } from '../lib/execution-smoke-route.js';
import { handler } from '../lambda/delivery-probe-handler.js';

test('probe IAM and target match the actual bounded coordinator queue, not research', () => {
  const env = { account: '000000000000', region: 'us-east-1' };
  const execution = Template.fromStack(new ExecutionPlaneStack(new App(), 'RouteExecution', { env })).toJSON();
  const entries = Object.entries(execution.Resources) as [string, any][];
  const mappings = entries.filter(([,r]) => r.Type === 'AWS::Lambda::EventSourceMapping');
  assert.equal(mappings.length, 1);
  const queueId = mappings[0][1].Properties.EventSourceArn['Fn::GetAtt'][0];
  const queue = execution.Resources[queueId];
  assert.equal(queue.Type, 'AWS::SQS::Queue');
  assert.equal(queue.Properties.QueueName, 'adaptive-rho-dev-execution-smoke');
  const coordinator = entries.find(([,r]) => r.Type === 'AWS::Lambda::Function'
    && r.Properties.FunctionName === 'adaptive-rho-dev-execution-coordinator')!;
  assert.deepEqual(mappings[0][1].Properties.FunctionName, { Ref: coordinator[0] });
  const workflow = entries.find(([,r]) => r.Type === 'AWS::StepFunctions::StateMachine')![1];
  assert.ok(JSON.stringify(workflow.Properties).includes(queueId));

  const probe = Template.fromStack(new DeliveryProbeStack(new App(), 'RouteProbe', { env,
    plan: { version: '14B.delivery.1', experimentId: 'step14b-delivery-20990101-route001',
      configurationHash: `sha256:${'a'.repeat(64)}`, imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 4070908800 }
  })).toJSON();
  const resources = Object.values(probe.Resources) as any[];
  const target = resources.find(r => r.Type === 'AWS::Lambda::Function').Properties.Environment.Variables.DELIVERY_PROBE_QUEUE;
  assert.equal(target, `https://sqs.us-east-1.amazonaws.com/${env.account}/${queue.Properties.QueueName}`);
  assert.equal(target, executionSmokeQueueUrl(env.account));
  const sends = resources.filter(r => r.Type === 'AWS::IAM::Policy')
    .flatMap(r => r.Properties.PolicyDocument.Statement).filter(s => [s.Action].flat().includes('sqs:SendMessage'));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].Resource, `arn:aws:sqs:us-east-1:${env.account}:${queue.Properties.QueueName}`);
});

test('runtime queue validator rejects research, foreign region and malformed hosts', () => {
  const valid = executionSmokeQueueUrl('000000000000');
  assert.equal(isExecutionSmokeQueueUrl(valid), true);
  for (const wrong of [valid.replace('-smoke', ''), valid.replace('us-east-1', 'eu-central-1'),
    valid.replace('sqs.', 'sqsX'), `${valid}/`, `${valid}?x=1`]) assert.equal(isExecutionSmokeQueueUrl(wrong), false);
  assert.throws(() => executionSmokeQueueUrl('invalid'));
});

test('handler refuses old research queue before constructing AWS clients', async () => {
  const previousPlan = process.env.DELIVERY_PROBE_PLAN, previousQueue = process.env.DELIVERY_PROBE_QUEUE;
  try {
    process.env.DELIVERY_PROBE_PLAN = JSON.stringify({ version: '14B.delivery.1',
      experimentId: 'step14b-delivery-20990101-route001', configurationHash: `sha256:${'a'.repeat(64)}`,
      imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 4070908800 });
    process.env.DELIVERY_PROBE_QUEUE = 'https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-execution';
    assert.deepEqual(await handler({}), { status: 'refused', acknowledged: 0 });
  } finally {
    if (previousPlan === undefined) delete process.env.DELIVERY_PROBE_PLAN; else process.env.DELIVERY_PROBE_PLAN = previousPlan;
    if (previousQueue === undefined) delete process.env.DELIVERY_PROBE_QUEUE; else process.env.DELIVERY_PROBE_QUEUE = previousQueue;
  }
});
