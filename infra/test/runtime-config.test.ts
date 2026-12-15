import assert from 'node:assert/strict';
import test from 'node:test';
import { runtimeConfigFromOutputs } from '../lib/runtime-config.js';

const values: Record<string, string> = {
  EnvironmentName: 'dev', Region: 'us-east-1', ApiUrl: 'https://example.invalid', ArtifactBucketName: 'bucket',
  ControlTableName: 'control', DistinguishedPointTableName: 'dp', WorkflowArn: 'workflow', SmokeWorkflowArn: 'smoke',
  ControlClientRoleArn: 'client-role'
};
for (const name of ['Generation', 'Evaluation', 'Selection', 'Execution', 'Reduction']) {
  values[`${name}QueueUrl`] = `queue-${name}`;
  values[`${name}TaskRoleArn`] = `role-${name}`;
}

test('runtime config export is strict and complete', () => {
  const result = runtimeConfigFromOutputs({ Stack: values });
  assert.equal(result.environment, 'dev');
  assert.equal(Object.keys(result.queues).length, 5);
  assert.equal(Object.keys(result.task_role_arns).length, 5);
  assert.throws(() => runtimeConfigFromOutputs({ One: values, Two: values }), /exactly one/);
  assert.throws(() => runtimeConfigFromOutputs({ Stack: { ...values, ApiUrl: undefined } }), /ApiUrl/);
});
