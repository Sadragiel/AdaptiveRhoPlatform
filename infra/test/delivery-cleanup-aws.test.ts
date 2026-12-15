import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupDeliveryAws } from '../scripts/support/delivery-cleanup-aws.js';
import { DeliveryCleanupView } from '../scripts/support/delivery-cleanup.js';
function fixture() {
  const scope = { experimentId: 'step14b-delivery-20260911-local001', configurationHash: `sha256:${'a'.repeat(64)}`,
    envelopeHash: 'b'.repeat(64), clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:7' };
  const token = '11111111-2222-3333-4444-555555555555';
  const arn = scope.clusterArn.replace(':cluster/', ':task/') + '/' + 'c'.repeat(32);
  const view: DeliveryCleanupView = { observedAt: 1000, deadline: 999, workflowStatus: 'RUNNING', cancelled: false,
    slotsComplete: true, tasks: [{ arn, clusterArn: scope.clusterArn, definition: scope.taskDefinitionArn,
      token, startedBy: token, status: 'RUNNING', desiredStatus: 'RUNNING', slotArn: arn, slotEnvelopeHash: scope.envelopeHash,
      tags: { ExperimentId: scope.experimentId, ConfigurationHash: scope.configurationHash,
        EnvelopeHash: scope.envelopeHash, LaunchToken: token } }] };
  let claimed = false, fail = ''; const calls: any[] = [];
  const port = { async send(c: any) {
    calls.push(c);
    if (c.constructor.name === 'PutCommand') {
      assert.equal(c.input.ConditionExpression, 'attribute_not_exists(pk)');
      assert.equal(c.input.Item.sk, 'CLEANUP#DELIVERY_ONCE');
      if (claimed) throw Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' });
      claimed = true;
    }
    if (c.constructor.name === fail) throw new Error('uncertain response');
    return {};
  } };
  return { scope, view, calls, fail: (name: string) => { fail = name; },
    run: () => cleanupDeliveryAws(scope, async () => view, port, port, port, () => 1000, scope.experimentId) };
}
test('AWS delivery cleanup persists intent before scoped latch, task and workflow stop', async () => {
  const f = fixture(); assert.equal(await f.run(), 'requested');
  assert.deepEqual(f.calls.map(c => c.constructor.name), ['PutCommand','UpdateCommand','StopTaskCommand','StopExecutionCommand']);
  assert.equal(f.calls[1].input.ExpressionAttributeValues[':hash'], f.scope.envelopeHash);
  assert.equal(f.calls[2].input.task, f.view.tasks[0].arn);
  assert.ok(f.calls[3].input.executionArn.endsWith(':' + f.scope.experimentId));
  assert.equal(await f.run(), 'already-claimed');
  assert.equal(f.calls.filter(c => c.constructor.name === 'StopTaskCommand').length, 1);
});
test('uncertain cleanup writes or stops never retry after fresh adapter invocation', async () => {
  for (const name of ['PutCommand','UpdateCommand','StopTaskCommand','StopExecutionCommand']) {
    const f = fixture(); f.fail(name); await assert.rejects(f.run(), /uncertain/);
    assert.equal(f.calls.at(-1).constructor.name, name); f.fail('');
    assert.equal(await f.run(), 'already-claimed');
  }
});
test('successful workflow and mismatched task cause no AWS mutations', async () => {
  const a = fixture(); a.view.workflowStatus = 'SUCCEEDED'; assert.equal(await a.run(), 'preserved-success');
  assert.equal(a.calls.length, 0);
  const b = fixture(); b.view.tasks[0].tags.ExperimentId = 'foreign'; await assert.rejects(b.run());
  assert.equal(b.calls.length, 0);
});
