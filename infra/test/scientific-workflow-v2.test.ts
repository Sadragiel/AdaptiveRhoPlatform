import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { scientificWorkflowDefinitionV2 } from '../lib/scientific-workflow-definition-v2.js';
import { scientificWorkflowGateV2 } from '../lib/scientific-workflow-gate-v2.js';
import { scientificStagesV2, scientificWorkKeyV2, parseScientificWorkV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';
import { AdaptiveRhoControlPlaneStack } from '../lib/control-plane-stack.js';
const id = 'v2-test', hash = `sha256:${'a'.repeat(64)}`;
const arn = 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:test';
const identity = { schema_version: '2.0.0', experiment_id: id, configuration_hash: hash };
const queues = Object.fromEntries(scientificStagesV2.map(s => [s, `queue-${s}`])) as any;

test('six-stage ASL preserves full ancestry, immutable identity and explicit verification without retries', () => {
  const d = scientificWorkflowDefinitionV2(queues, 'gate');
  const refs: StageArtifactV2[] = [];
  for (const [i, stage] of scientificStagesV2.entries()) {
    const title = stage[0].toUpperCase() + stage.slice(1), dispatch = d.States[`Dispatch${title}`];
    assert.equal(dispatch.Parameters.QueueUrl, `queue-${stage}`);
    assert.equal(dispatch.ResultPath, `$.results.${stage}`);
    assert.equal(dispatch.Next, `Verify${title}`);
    const m = dispatch.Parameters.MessageBody;
    if (i) assert.equal(m['dependencies.$'], `States.Array(${scientificStagesV2.slice(0, i).map(s => `$.results.${s}`).join(', ')})`);
    else assert.deepEqual(m.dependencies, []);
    assert.equal(parseScientificWorkV2(JSON.stringify({ ...identity, task_class: stage, dependencies: refs, task_token: 'synthetic' }), stage).dependencies.length, i);
    refs.push({ stage, experiment_id: id, configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage)}/manifest.json`, version_id: 'v1', sha256: hash });
  }
  assert.equal(d.States.VerifyEvaluation.Next, 'DispatchTraining');
  assert.equal(d.States.VerifyReduction.Next, 'Succeeded');
  assert.equal(d.States.Cancel.Catch[0].Next, 'CancellationUnconfirmed');
  for (const state of Object.values(d.States)) assert.equal(state.Retry, undefined);
});

test('gate rejects injected state and forged callback; accepted reference alone passes', async () => {
  const ref = { stage: 'generation', experiment_id: id, configuration_hash: hash,
    key: `${scientificWorkKeyV2(id, hash, 'generation')}/manifest.json`, version_id: 'v1', sha256: hash };
  const calls: string[] = [];
  const store: any = { async bindWorkflow() { calls.push('bind'); }, async inspectWorkflow() { calls.push('binding'); },
    async inspect() { return { registration: { configurationHash: hash }, state: { cancelled: false, deadline: 200 } }; },
    async completed() { return ref; }, async cancel() { calls.push('cancel'); } };
  const begin = { operation: 'begin', execution_arn: arn, request: identity };
  assert.deepEqual(await scientificWorkflowGateV2(begin, store, 100), { ...identity, results: {} });
  await assert.rejects(scientificWorkflowGateV2({ ...begin, request: { ...identity, results: { training: {} } } }, store, 100));
  assert.deepEqual(calls, ['bind']);
  const verify = { operation: 'verify', execution_arn: arn, request: { ...identity, stage: 'generation', artifact: ref } };
  await assert.rejects(scientificWorkflowGateV2({ ...verify, request: { ...verify.request, artifact: { ...ref, version_id: 'forged' } } }, store, 100), /accepted/);
  assert.deepEqual(await scientificWorkflowGateV2(verify, store, 100), { verified: true });
  await assert.rejects(scientificWorkflowGateV2(verify, store, 201), /inactive/);
  await scientificWorkflowGateV2({ ...begin, operation: 'cancel' }, store, 201);
  assert.equal(calls.at(-1), 'cancel');
});

test('gate does not retry a lost workflow claim reply or cancel a different execution', async () => {
  let calls = 0;
  const store: any = { async bindWorkflow() { calls++; throw new Error('lost reply'); },
    async inspectWorkflow() { throw new Error('binding mismatch'); }, async cancel() { assert.fail('must not cancel'); } };
  await assert.rejects(scientificWorkflowGateV2({ operation: 'begin', execution_arn: arn, request: identity }, store), /lost reply/);
  assert.equal(calls, 1);
  await assert.rejects(scientificWorkflowGateV2({ operation: 'cancel', execution_arn: arn, request: identity }, store), /binding/);
});

test('opt-in dev synthesis adds isolated workflow and queues without altering legacy resources', () => {
  const make = (enabled: boolean) => Template.fromStack(new AdaptiveRhoControlPlaneStack(new App(), 'Compare', {
    environmentName: 'dev', scientificV2: enabled })).toJSON();
  const before = make(false), after = make(true);
  for (const [key, value] of Object.entries(before.Resources)) assert.deepEqual(after.Resources[key], value, `legacy resource changed: ${key}`);
  for (const [key, value] of Object.entries(before.Outputs)) assert.deepEqual(after.Outputs[key], value);
  const added: any[] = Object.entries(after.Resources).filter(([k]) => !before.Resources[k]).map(([,v]) => v);
  assert.equal(added.filter(r => r.Type === 'AWS::SQS::Queue').length, 12);
  assert.equal(added.filter(r => r.Type === 'AWS::StepFunctions::StateMachine').length, 1);
  assert.equal(added.filter(r => r.Type === 'AWS::Lambda::Function').length, 1);
  assert.ok(!added.some(r => /ECS|EC2|Events::Rule|EventSourceMapping/.test(r.Type)));
  const machine = added.find(r => r.Type === 'AWS::StepFunctions::StateMachine');
  assert.equal(machine.Properties.StateMachineName, 'adaptive-rho-dev-scientific-v2');
  assert.equal(machine.Properties.LoggingConfiguration.IncludeExecutionData, false);
  assert.throws(() => new AdaptiveRhoControlPlaneStack(new App(), 'NotStaging', { environmentName: 'staging', scientificV2: true }), /dev-only/);
});
