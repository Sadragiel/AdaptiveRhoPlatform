import assert from 'node:assert/strict';
import test from 'node:test';
import { DeliverySnapshotAws, DeliveryReadScope } from '../scripts/support/delivery-snapshot.js';
function fixture() {
  const scope: DeliveryReadScope = { accountId: '000000000000', envelopeHash: 'a'.repeat(64),
    reservedMicroUsd: 100000, monthlyReservedMicroUsd: 200000, month: '2026-09', deadline: 1900,
    plan: { version: '14B.delivery.1', experimentId: 'step14b-delivery-20260911-local001',
      configurationHash: `sha256:${'b'.repeat(64)}`, imageDigest: `sha256:${'c'.repeat(64)}`, expiresAt: 2000 } };
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const workflowArn = `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${scope.plan.experimentId}`;
  const token = '11111111-2222-3333-4444-555555555555';
  const state: any = { kind: 'ADMISSION', envelope_hash: scope.envelopeHash, reserved_micro_usd: 100000,
    starts: 1, active: 1, cancelled: false, admission: { work: { taskClass: 'execution',
      experimentId: scope.plan.experimentId, configurationHash: scope.plan.configurationHash },
      clusterArn: cluster, month: scope.month, deadline: 1900, envelope: { imageDigest: scope.plan.imageDigest,
        environment: 'dev', region: 'us-east-1', maxTaskStarts: 2, maxConcurrentTasks: 2, vcpu: 1, memoryGiB: 2 } } };
  const slot: any = { pk: `ADMISSION#${scope.plan.experimentId}`, sk: `LAUNCH#${token}`, token,
    envelope_hash: scope.envelopeHash, partition_index: 0, status: 'RESERVED',
    task_arn: cluster.replace(':cluster/', ':task/') + '/' + 'd'.repeat(32) };
  const task = { taskArn: slot.task_arn, clusterArn: cluster,
    taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:7',
    startedBy: token, lastStatus: 'RUNNING', desiredStatus: 'RUNNING', containers: [{ name: 'worker',
      image: `000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${scope.plan.imageDigest}` }],
    tags: Object.entries({ ExperimentId: scope.plan.experimentId, ConfigurationHash: scope.plan.configurationHash,
      EnvelopeHash: scope.envelopeHash, LaunchToken: token }).map(([key,value]) => ({ key,value })) };
  let paged = false, drift = false, missingGlobal = false, month = 200000;
  const calls: string[] = [];
  const ddb = { async send(c: any) {
    calls.push(c.constructor.name);
    if (c.constructor.name === 'TransactGetCommand') {
      assert.ok(c.input.TransactItems.every((x: any) => !x.Get.Key.pk.startsWith('CALLBACK#')));
      return { Responses: [structuredClone(state), missingGlobal ? undefined : { active: state.active },
        { reserved_micro_usd: month }, undefined,
        { configuration_hash: scope.plan.configurationHash, execution_arn: workflowArn }].map(Item => ({ Item })) };
    }
    if (c.constructor.name === 'QueryCommand') return { Items: [slot], ...(paged ? { LastEvaluatedKey: {} } : {}) };
    assert.equal(c.constructor.name, 'GetCommand'); return { Item: { ...state, ...(drift ? { active: 0 } : {}) } };
  } };
  const ecs = { async send(c: any) { calls.push(c.constructor.name); assert.equal(c.constructor.name, 'DescribeTasksCommand'); return { tasks: [task] }; } };
  const sfn = { async send(c: any) { calls.push(c.constructor.name); assert.equal(c.constructor.name, 'DescribeExecutionCommand');
    return { executionArn: workflowArn, status: 'RUNNING' }; } };
  return { scope, state, slot, task, calls, read: () => new DeliverySnapshotAws(scope, ddb, ecs, sfn, () => 1000).read(),
    paged: () => { paged = true; }, drift: () => { drift = true; }, missingGlobal: () => { missingGlobal = true; },
    changeMonth: () => { month++; } };
}
test('delivery snapshot reads exact records without tokens or mutations', async () => {
  const f = fixture(), s = await f.read(); assert.equal(s.slotsComplete, true); assert.equal(s.allTasksStopped, false);
  assert.equal(s.globalActive, 1); assert.equal(s.tasks.length, 1); assert.deepEqual(s.receipts, []);
  assert.deepEqual(f.calls, ['TransactGetCommand','QueryCommand','DescribeTasksCommand','DescribeExecutionCommand','GetCommand']);
});
test('unattached reservation is never reported stopped or complete', async () => {
  const f = fixture(); delete f.slot.task_arn; const s = await f.read();
  assert.equal(s.slotsComplete, false); assert.equal(s.allTasksStopped, false); assert.equal(s.tasks.length, 0);
});
test('missing capacity or changed monthly reservation fails closed', async () => {
  const a = fixture(); a.missingGlobal(); await assert.rejects(a.read(), /capacity/);
  const b = fixture(); b.changeMonth(); await assert.rejects(b.read());
});
test('paginated inventory and wrong task identity are not accepted', async () => {
  const a = fixture(); a.paged(); await assert.rejects(a.read(), /incomplete/);
  const b = fixture(); b.task.startedBy = 'foreign'; await assert.rejects(b.read());
});
test('concurrent admission transition requires new read-only snapshot', async () => {
  const f = fixture(); f.drift(); await assert.rejects(f.read(), /admission changed/);
});
test('only confirmed stopped tasks provide closure evidence', async () => {
  const f = fixture(); f.task.lastStatus = 'STOPPED'; f.task.desiredStatus = 'STOPPED'; f.state.active = 0;
  const s = await f.read(); assert.equal(s.allTasksStopped, true); assert.equal(s.globalActive, 0);
});
