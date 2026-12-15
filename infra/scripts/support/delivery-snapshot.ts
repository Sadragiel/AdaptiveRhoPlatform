import assert from 'node:assert/strict';
import { GetCommand, QueryCommand, TransactGetCommand } from '@aws-sdk/lib-dynamodb';
import { DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { DescribeExecutionCommand } from '@aws-sdk/client-sfn';
import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';
import { DeliveryCleanupView } from './delivery-cleanup.js';
type Port = { send(command: any): Promise<any> };
export interface DeliveryReadScope {
  plan: DeliveryProbePlan; accountId: string; envelopeHash: string;
  reservedMicroUsd: number; month: string; monthlyReservedMicroUsd: number; deadline: number;
}
/** Read-only live adapter. Never reads CALLBACK rows. Evidence is deliberately
 * separate from artifact verification; no zero defaults for missing ledgers.
 * Caller constructs clients with maxAttempts1. No AWS calls at import time.
 */
export class DeliverySnapshotAws {
  readonly clusterArn: string; readonly taskDefinitionArn: string; readonly workflowArn: string;
  constructor(readonly scope: DeliveryReadScope, private readonly ddb: Port,
    private readonly ecs: Port, private readonly sfn: Port, private readonly clock: () => number) {
    probePlanHash(scope.plan);
    assert.match(scope.accountId, /^[0-9]{12}$/); assert.match(scope.envelopeHash, /^[a-f0-9]{64}$/);
    assert.match(scope.month, /^\d{4}-(0[1-9]|1[0-2])$/);
    assert.ok(Number.isSafeInteger(scope.deadline) && scope.deadline > 900 && scope.deadline <= scope.plan.expiresAt);
    assert.ok(Number.isSafeInteger(scope.reservedMicroUsd) && scope.reservedMicroUsd > 0);
    assert.ok(Number.isSafeInteger(scope.monthlyReservedMicroUsd)
      && scope.monthlyReservedMicroUsd >= scope.reservedMicroUsd && scope.monthlyReservedMicroUsd <= 4000000);
    this.clusterArn = `arn:aws:ecs:us-east-1:${scope.accountId}:cluster/adaptive-rho-dev-execution`;
    this.taskDefinitionArn = `arn:aws:ecs:us-east-1:${scope.accountId}:task-definition/adaptive-rho-dev-worker:7`;
    this.workflowArn = `arn:aws:states:us-east-1:${scope.accountId}:execution:adaptive-rho-dev-execution-smoke:${scope.plan.experimentId}`;
  }
  async read() {
    const observedAt = this.clock(), { plan } = this.scope, id = plan.experimentId;
    assert.ok(Number.isSafeInteger(observedAt) && observedAt >= 0);
    const TableName = 'adaptive-rho-dev-control-metadata';
    const keys = [
      { pk: `ADMISSION#${id}`, sk: 'STATE' }, { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' },
      { pk: `MONTH#${this.scope.month}`, sk: 'EXECUTION_RESERVATIONS' },
      { pk: `PROBE#${id}`, sk: 'DELIVERY' }, { pk: `EXPERIMENT#${id}`, sk: 'METADATA' }
    ];
    const tx = await this.ddb.send(new TransactGetCommand({ TransactItems: keys.map(Key => ({ Get: { TableName, Key } })) }));
    assert.equal(tx.Responses?.length, keys.length);
    const [state, global, month, probe, metadata] = tx.Responses.map((x: any) => x.Item);
    assert.equal(state?.kind, 'ADMISSION'); assert.equal(state.envelope_hash, this.scope.envelopeHash);
    assert.deepEqual(state.admission?.work, { taskClass: 'execution', experimentId: id, configurationHash: plan.configurationHash });
    assert.equal(state.admission.clusterArn, this.clusterArn); assert.equal(state.admission.month, this.scope.month);
    const envelope = state.admission.envelope;
    assert.equal(envelope.imageDigest, plan.imageDigest); assert.equal(envelope.environment, 'dev');
    assert.equal(envelope.region, 'us-east-1'); assert.equal(envelope.maxTaskStarts, 2);
    assert.equal(envelope.maxConcurrentTasks, 2); assert.equal(envelope.vcpu, 1); assert.equal(envelope.memoryGiB, 2);
    assert.equal(state.reserved_micro_usd, this.scope.reservedMicroUsd);
    assert.equal(month?.reserved_micro_usd, this.scope.monthlyReservedMicroUsd);
    for (const [value, max] of [[state.starts, 2], [state.active, state.starts], [global?.active, 2]])
      assert.ok(Number.isSafeInteger(value) && value >= 0 && value <= max, 'invalid capacity ledger');
    assert.ok(global.active >= state.active); assert.equal(typeof state.cancelled, 'boolean');
    assert.equal(state.admission.deadline, this.scope.deadline);
    assert.equal(metadata?.configuration_hash, plan.configurationHash); assert.equal(metadata.execution_arn, this.workflowArn);
    const receipts: string[] = [];
    if (probe) {
      assert.equal(probe.plan_hash, probePlanHash(plan)); assert.equal(probe.status, 'CLAIMED');
      for (let i = 0; i < 3; i++) if (probe[`receipt${i}`] !== undefined) {
        assert.match(probe[`receipt${i}`], /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
        assert.equal(receipts.length, i, 'non-contiguous probe receipts'); receipts.push(probe[`receipt${i}`]);
      }
      assert.equal(new Set(receipts).size, receipts.length);
    }
    const query = await this.ddb.send(new QueryCommand({ TableName, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': `ADMISSION#${id}`, ':prefix': 'LAUNCH#' }, Limit: 3 }));
    assert.ok(!query.LastEvaluatedKey && (query.Items ?? []).length <= 2, 'incomplete slot inventory');
    const slots = query.Items ?? [], tokens = new Set<string>(), partitions = new Set<number>();
    const tasks: DeliveryCleanupView['tasks'] = [];
    for (const slot of slots) {
      assert.equal(slot.pk, `ADMISSION#${id}`); assert.equal(slot.sk, `LAUNCH#${slot.token}`);
      assert.match(slot.token, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
      assert.equal(slot.envelope_hash, this.scope.envelopeHash);
      assert.ok(['RESERVED','STOPPED'].includes(slot.status));
      assert.ok([0,1].includes(slot.partition_index) && !partitions.has(slot.partition_index) && !tokens.has(slot.token));
      tokens.add(slot.token); partitions.add(slot.partition_index);
      if (!slot.task_arn) continue; // Unattached reservation is not a stopped task.
      const prefix = this.clusterArn.replace(':cluster/', ':task/') + '/';
      assert.ok(slot.task_arn.startsWith(prefix)); assert.match(slot.task_arn.slice(prefix.length), /^[a-f0-9]{32}$/);
      const result = await this.ecs.send(new DescribeTasksCommand({ cluster: this.clusterArn, tasks: [slot.task_arn], include: ['TAGS'] }));
      assert.ok(!result.failures?.length && result.tasks?.length === 1, 'task state unknown');
      const t = result.tasks[0]; assert.equal(t.taskArn, slot.task_arn); assert.equal(t.clusterArn, this.clusterArn);
      assert.equal(t.taskDefinitionArn, this.taskDefinitionArn); assert.equal(t.startedBy, slot.token);
      assert.equal(t.containers?.length, 1); assert.equal(t.containers[0].name, 'worker');
      assert.equal(t.containers[0].image, `${this.scope.accountId}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${plan.imageDigest}`);
      const tags = Object.fromEntries((t.tags ?? []).map((x: any) => [x.key, x.value]));
      assert.equal(Object.keys(tags).length, t.tags?.length);
      for (const [key, value] of Object.entries({ ExperimentId: id, ConfigurationHash: plan.configurationHash,
        EnvelopeHash: this.scope.envelopeHash, LaunchToken: slot.token })) assert.equal(tags[key], value);
      assert.ok(['PROVISIONING','PENDING','ACTIVATING','RUNNING','DEACTIVATING','STOPPING','DEPROVISIONING','STOPPED'].includes(t.lastStatus));
      assert.ok(['RUNNING','STOPPED'].includes(t.desiredStatus));
      tasks.push({ arn: t.taskArn, clusterArn: t.clusterArn, definition: t.taskDefinitionArn,
        token: slot.token, startedBy: t.startedBy, status: t.lastStatus, desiredStatus: t.desiredStatus,
        tags, slotArn: slot.task_arn, slotEnvelopeHash: slot.envelope_hash });
    }
    const workflow = await this.sfn.send(new DescribeExecutionCommand({ executionArn: this.workflowArn }));
    assert.equal(workflow.executionArn, this.workflowArn);
    assert.ok(['RUNNING','SUCCEEDED','FAILED','TIMED_OUT','ABORTED'].includes(workflow.status));
    // A reservation concurrent with our reads invalidates closure, not permission
    // to guess. Final state is re-read; changed ledger requires another snapshot.
    const after = (await this.ddb.send(new GetCommand({ TableName, Key: keys[0], ConsistentRead: true }))).Item;
    assert.deepEqual(after, state, 'admission changed during snapshot; retry read-only');
    const slotsComplete = slots.length === state.starts && tasks.length === slots.length;
    return { observedAt, state, globalActive: global.active, receipts, probePlanHash: probe?.plan_hash,
      workflow, slotsComplete, tasks,
      allTasksStopped: slotsComplete && tasks.every(t => t.status === 'STOPPED'),
      cleanupView: { observedAt, deadline: state.admission.deadline, workflowStatus: workflow.status,
        cancelled: state.cancelled, slotsComplete, tasks } satisfies DeliveryCleanupView };
  }
}
