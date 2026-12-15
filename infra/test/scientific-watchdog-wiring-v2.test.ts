import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
import { handler } from '../lambda/scientific-execution-watchdog-handler.js';

test('opt-in changes only watchdog code and narrowly scoped role policy', () => {
  const make = (enabled: boolean) => Template.fromStack(new ExecutionPlaneStack(new App(), 'CompareWatchdog', {
    env: { region: 'us-east-1' }, scientificWatchdogV2: enabled })).toJSON();
  const before = make(false), after = make(true);
  assert.deepEqual(Object.keys(before.Resources), Object.keys(after.Resources));
  const changed = Object.keys(before.Resources).filter(k => JSON.stringify(before.Resources[k]) !== JSON.stringify(after.Resources[k]));
  assert.equal(changed.length, 2);
  for (const key of changed) {
    const b = structuredClone(before.Resources[key]), a = structuredClone(after.Resources[key]);
    if (a.Type === 'AWS::Lambda::Function') {
      assert.equal(a.Properties.FunctionName, 'adaptive-rho-dev-execution-watchdog');
      delete b.Properties.Code; delete a.Properties.Code;
    } else {
      assert.equal(a.Type, 'AWS::IAM::Policy');
      const statements = a.Properties.PolicyDocument.Statement;
      const index = statements.findIndex((s: any) => s.Sid === 'ScientificCampaignWatchdogWrites');
      assert.ok(index >= 0);
      const [extra] = statements.splice(index, 1);
      assert.equal(extra.Action, 'dynamodb:PutItem');
      assert.deepEqual(extra.Condition, { StringEquals: { 'aws:RequestedRegion': 'us-east-1' }, Null: { 'dynamodb:LeadingKeys': 'false' },
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['SCIENTIFIC_CAMPAIGN#v2-*'] } });
      assert.ok(JSON.stringify(extra.Resource).includes('adaptive-rho-dev-control-metadata'));
    }
    assert.deepEqual(a, b);
  }
  assert.deepEqual(before.Outputs, after.Outputs);
  assert.deepEqual(before.Parameters, after.Parameters);
});

test('handler rejects invalid target before constructing AWS clients', async () => {
  const prior = process.env.EXECUTION_CLUSTER_ARN;
  try {
    for (const value of ['', 'foreign', 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution\n']) {
      process.env.EXECUTION_CLUSTER_ARN = value;
      await assert.rejects(handler(), /invalid scientific watchdog cluster/);
    }
  } finally {
    if (prior === undefined) delete process.env.EXECUTION_CLUSTER_ARN;
    else process.env.EXECUTION_CLUSTER_ARN = prior;
  }
});
