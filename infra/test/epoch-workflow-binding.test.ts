import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './epoch-result-fixture.js';
import { serializeEpochWorkPlan, epochWorkPlanHash, executionProfileHash } from '../lib/epoch-work-plan.js';
import { inspectEpochWorkflowBinding } from '../lib/epoch-workflow-binding.js';

function setup() {
  const target = JSON.parse(fixture().expected.canonicalPlan), root = 'original-workflow';
  const initial = { ...target, experiment_id: root, configuration_hash: 'sha256:' + '1'.repeat(64) };
  initial.execution_profile_hash = executionProfileHash(initial);
  const wire = epochWorkPlanHash(target), hash = initial.configuration_hash;
  const binding: any = { rootAdmissionId: root, prepared: { canonical_plan: serializeEpochWorkPlan(initial),
    wire_plan_hash: epochWorkPlanHash(initial), envelope_hash: 'envelope' } };
  const state: any = { kind: 'ADMISSION', cancelled: false, envelope_hash: 'envelope',
    epoch_current: { campaign: target.campaign_id, epoch_id: target.epoch_id, experiment_id: target.experiment_id, wire_hash: wire },
    admission: { deadline: target.deadline_unix_seconds, work: { experimentId: root, taskClass: 'execution', configurationHash: hash } } };
  const metadata: any = { status: 'EXECUTION_QUEUED', configuration_hash: hash,
    execution_arn: 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:original' };
  const callback: any = { configuration_hash: hash, delivered: false, task_token: 'synthetic-secret-token' };
  const doc: any = { send: async (c: any) => {
    assert.equal(c.constructor.name, 'TransactGetCommand');
    assert.deepEqual(c.input.TransactItems.map((i: any) => i.Get.Key.pk), ['ADMISSION#' + root, 'EXPERIMENT#' + root, 'CALLBACK#' + root]);
    return { Responses: [state, metadata, callback].map(Item => ({ Item })) };
  } };
  const transition: any = { inspect: async () => ({ target }) };
  return { state, metadata, callback, target, transition,
    run: (now = 1) => inspectEpochWorkflowBinding(doc, 'local-table', { inspect: async () => binding }, transition,
      serializeEpochWorkPlan(target), wire, now) };
}
test('binds original workflow to distinct target configuration without exposing token', async () => {
  const f = setup(), result = await f.run();
  assert.equal(result.root, 'original-workflow'); assert.notEqual(result.workflowConfigurationHash, result.configurationHash);
  assert.match(result.callbackTokenHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(result).includes(f.callback.task_token), false); assert.ok(Object.isFrozen(result));
});
test('scope drift and cancellation reject before any callback', async () => {
  for (const change of [(f: ReturnType<typeof setup>) => f.state.cancelled = true,
    (f: ReturnType<typeof setup>) => f.metadata.status = 'CANCELLED',
    (f: ReturnType<typeof setup>) => f.callback.configuration_hash = f.target.configuration_hash,
    (f: ReturnType<typeof setup>) => f.state.epoch_current.wire_hash = 'wrong',
    (f: ReturnType<typeof setup>) => f.state.admission.work.experimentId = 'other']) {
    const f = setup(); change(f); await assert.rejects(f.run());
  }
});
test('delivered, failed, malformed token or untrusted execution URI rejects', async () => {
  for (const change of [(f: ReturnType<typeof setup>) => f.callback.delivered = true,
    (f: ReturnType<typeof setup>) => f.callback.failed = true,
    (f: ReturnType<typeof setup>) => f.callback.task_token = '',
    (f: ReturnType<typeof setup>) => f.metadata.execution_arn += '\n']) {
    const f = setup(); change(f); await assert.rejects(f.run());
  }
});
test('stale transition or expired time cannot bind workflow', async () => {
  const f = setup(); const other = { ...f.target, experiment_id: 'other' };
  other.execution_profile_hash = executionProfileHash(other);
  f.transition.inspect = async () => ({ target: other });
  await assert.rejects(f.run(), /target changed/);
  const g = setup(); await assert.rejects(g.run(g.target.deadline_unix_seconds), /time/);
});
