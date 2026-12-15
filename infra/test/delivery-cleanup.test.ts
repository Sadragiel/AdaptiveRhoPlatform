import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupDelivery, DeliveryCleanupScope, DeliveryCleanupView } from '../scripts/support/delivery-cleanup.js';
const scope: DeliveryCleanupScope = { experimentId: 'step14b-delivery-20990101-local001', configurationHash: `sha256:${'a'.repeat(64)}`,
  envelopeHash: 'b'.repeat(64), clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
  taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:7' };
function fixture() {
  const arn = scope.clusterArn.replace(':cluster/', ':task/') + '/' + 'c'.repeat(32), token = '00000000-0000-0000-0000-000000000001';
  const view: DeliveryCleanupView = { observedAt: 1000, deadline: 1000, workflowStatus: 'RUNNING', cancelled: false, slotsComplete: true,
    tasks: [{ arn, slotArn: arn, clusterArn: scope.clusterArn, definition: scope.taskDefinitionArn, token, startedBy: token,
      status: 'RUNNING', desiredStatus: 'RUNNING', slotEnvelopeHash: scope.envelopeHash,
      tags: { ExperimentId: scope.experimentId, ConfigurationHash: scope.configurationHash, EnvelopeHash: scope.envelopeHash, LaunchToken: token } }] };
  const events: string[] = []; let claimed = false;
  const ports = { async inspect() { return view; }, async claimOnce() { if (claimed) return false; claimed = true; events.push('claim'); return true; },
    async latchAdmission() { events.push('latch'); }, async stopTask(a: string) { assert.equal(a, arn); events.push('stop'); }, async stopWorkflow() { events.push('workflow'); } };
  return { view, events, ports };
}
test('cleanup validates then claims/latches before stops and never repeats mutations', async () => {
  const f = fixture(); assert.equal(await cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId), 'requested');
  assert.deepEqual(f.events, ['claim','latch','stop','workflow']);
  assert.equal(await cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId), 'already-claimed');
  assert.equal(f.events.length, 4);
});
test('foreign target, incomplete inventory and mismatched slot refuse before mutation', async () => {
  for (const edit of [(s: DeliveryCleanupView) => { s.tasks[0].tags.ExperimentId = 'other'; },
    (s: DeliveryCleanupView) => { s.slotsComplete = false; }, (s: DeliveryCleanupView) => { s.tasks[0].slotArn = 'wrong'; }]) {
    const f = fixture(); edit(f.view); await assert.rejects(cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId)); assert.deepEqual(f.events, []);
  }
});
test('successful workflow is preserved and early cleanup is refused', async () => {
  const f = fixture(); f.view.workflowStatus = 'SUCCEEDED'; assert.equal(await cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId), 'preserved-success'); assert.deepEqual(f.events, []);
  const g = fixture(); g.view.deadline = 1500; await assert.rejects(cleanupDelivery(scope, g.ports, () => 1000, scope.experimentId), /not due/);
});
test('lost stop response stops the pass; fresh attempt cannot repeat it', async () => {
  const f = fixture(); f.ports.stopTask = async () => { f.events.push('uncertain-stop'); throw new Error('lost'); };
  await assert.rejects(cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId), /lost/);
  assert.equal(await cleanupDelivery(scope, f.ports, () => 1000, scope.experimentId), 'already-claimed');
  assert.deepEqual(f.events, ['claim','latch','uncertain-stop']);
});
test('slow claim prevents using stale targets', async () => {
  const f = fixture(); let time = 1000;
  f.ports.claimOnce = async () => { time = 1010; return true; };
  await assert.rejects(cleanupDelivery(scope, f.ports, () => time, scope.experimentId), /stale/); assert.deepEqual(f.events, []);
});
