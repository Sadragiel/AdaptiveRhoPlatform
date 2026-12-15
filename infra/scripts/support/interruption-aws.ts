import assert from 'node:assert/strict';
import { GetCommand, QueryCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DescribeTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import { DescribeExecutionCommand, StopExecutionCommand } from '@aws-sdk/client-sfn';
import { InterruptScope, InterruptSnapshot, validateScope } from './interruption-guard.js';

type Port = { send(command: any): Promise<any> };
const table = 'adaptive-rho-dev-control-metadata';
/** Only caller-supplied clients, maxAttempts:1 required. Never reads CALLBACK rows.
 * No client creation or cloud calls at import. No RunTask or release/refund API.
 */
export class InterruptionAws {
  readonly workflowArn: string;
  constructor(readonly scope: InterruptScope, protected readonly ddb: Port,
    protected readonly ecs: Port, private readonly sfn: Port, protected readonly clock: () => number,
    scopeValidator: (scope: InterruptScope) => void = validateScope) {
    scopeValidator(scope);
    this.workflowArn = `arn:aws:states:us-east-1:${scope.clusterArn.split(':')[4]}:execution:adaptive-rho-dev-execution-smoke:${scope.experimentId}`;
  }
  protected async get(pk: string, sk: string) {
    return (await this.ddb.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  }
  async state() {
    const r = await this.get(`ADMISSION#${this.scope.experimentId}`, 'STATE');
    assert.equal(r?.kind, 'ADMISSION'); assert.equal(r.envelope_hash, this.scope.envelopeHash);
    assert.equal(r.admission?.work?.experimentId, this.scope.experimentId);
    assert.equal(r.admission.work.configurationHash, this.scope.configurationHash);
    assert.equal(r.admission.clusterArn, this.scope.clusterArn);
    assert.equal(r.admission.envelope.imageDigest, this.scope.imageDigest);
    assert.equal(r.admission.envelope.maxTaskStarts, 3); assert.equal(r.admission.envelope.maxConcurrentTasks, 2);
    assert.ok(Number.isSafeInteger(r.starts) && r.starts >= 0 && r.starts <= 3);
    assert.ok(Number.isSafeInteger(r.active) && r.active >= 0 && r.active <= 2);
    assert.equal(typeof r.cancelled, 'boolean');
    return r;
  }
  async slots() {
    const r = await this.ddb.send(new QueryCommand({ TableName: table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': `ADMISSION#${this.scope.experimentId}`, ':prefix': 'LAUNCH#' }, Limit: 4 }));
    assert.ok(!r.LastEvaluatedKey && (r.Items ?? []).length <= 3, 'incomplete or excessive slot inventory');
    const seen = new Set<string>();
    for (const slot of r.Items ?? []) {
      assert.equal(slot.pk, `ADMISSION#${this.scope.experimentId}`);
      assert.match(slot.token, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
      assert.equal(slot.sk, `LAUNCH#${slot.token}`); assert.equal(slot.envelope_hash, this.scope.envelopeHash);
      assert.ok(!seen.has(slot.token)); seen.add(slot.token);
      assert.ok(slot.partition_index === 0 || slot.partition_index === 1);
      assert.ok(['RESERVED', 'STOPPED'].includes(slot.status));
      if (slot.task_arn) this.taskScope(slot.task_arn);
    }
    return r.Items ?? [];
  }
  protected taskScope(arn: string) {
    const prefix = this.scope.clusterArn.replace(':cluster/', ':task/') + '/';
    assert.ok(typeof arn === 'string' && arn.startsWith(prefix) && /^[a-f0-9]{32}$/.test(arn.slice(prefix.length)));
  }
  private async task(slot: any) {
    this.taskScope(slot.task_arn);
    const r = await this.ecs.send(new DescribeTasksCommand({ cluster: this.scope.clusterArn, tasks: [slot.task_arn], include: ['TAGS'] }));
    assert.ok(!r.failures?.length && r.tasks?.length === 1);
    const t = r.tasks[0]; assert.equal(t.taskArn, slot.task_arn); assert.equal(t.clusterArn, this.scope.clusterArn);
    assert.equal(t.taskDefinitionArn, this.scope.taskDefinitionArn); assert.equal(t.startedBy, slot.token);
    assert.equal(t.containers?.length, 1); assert.equal(t.containers[0].name, 'worker');
    assert.equal(t.containers[0].image, `${this.scope.clusterArn.split(':')[4]}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${this.scope.imageDigest}`);
    const tags = t.tags ?? []; const m = new Map(tags.map((x: any) => [x.key,x.value]));
    assert.equal(m.size, tags.length);
    for (const [key,value] of Object.entries({ExperimentId:this.scope.experimentId, ConfigurationHash:this.scope.configurationHash,
      LaunchToken:slot.token, EnvelopeHash:this.scope.envelopeHash})) assert.equal(m.get(key),value);
    return t;
  }
  async workflow() { return this.sfn.send(new DescribeExecutionCommand({ executionArn: this.workflowArn })); }
  async monitorSnapshot() {
    const state = await this.state(), workflow = await this.workflow(), slots = await this.slots();
    const tasks = [];
    for (const slot of slots) {
      if (!slot.task_arn) continue;
      const t = await this.task(slot);
      tasks.push({ arn: t.taskArn, partition: slot.partition_index, status: t.lastStatus,
        exitCode: t.containers[0].exitCode, startedAt: t.startedAt, stoppedAt: t.stoppedAt });
    }
    const intent = await this.get(`ADMISSION#${this.scope.experimentId}`, 'INJECTION#ONCE');
    if (intent) { assert.equal(intent.envelope_hash, this.scope.envelopeHash); this.taskScope(intent.task_arn); }
    return { state, workflow, tasks, intent, unattached: slots.filter((s: any) => !s.task_arn).length };
  }
  async inspect(): Promise<InterruptSnapshot> {
    const observedAt = this.clock(), state = await this.state(), workflow = await this.workflow();
    const candidates = (await this.slots()).filter((s: any) => s.partition_index === 0 && s.status === 'RESERVED' && s.task_arn);
    assert.ok(candidates.length <= 1, 'ambiguous partition target');
    // Not-yet-launched/completed is a bounded polling state, not permission to guess.
    if (!candidates.length) throw new InterruptionNotReady();
    const slot = candidates[0], task = await this.task(slot);
    const lease = await this.get(`EXPERIMENT#${this.scope.experimentId}`,
      `WORK#jobs/execution/${this.scope.experimentId}/${this.scope.configurationHash.slice(7)}#PARTITION#0`);
    if (!lease) throw new InterruptionNotReady();
    assert.ok(['RUNNING','COMPLETE'].includes(lease.status));
    return { observedAt, workflowStatus: workflow.status, cancelled: state.cancelled, totalStarts: state.starts,
      maxStarts: 3, maxConcurrent: 2, deadline: state.admission.deadline, partition: 0,
      partitionComplete: lease.status === 'COMPLETE', leaseExpires: lease.lease_expires,
      taskArn: task.taskArn, taskDefinitionArn: task.taskDefinitionArn, clusterArn: task.clusterArn,
      taskStatus: task.lastStatus, desiredStatus: task.desiredStatus, startedBy: task.startedBy,
      imageDigest: this.scope.imageDigest, launchToken: slot.token, slotTaskArn: slot.task_arn,
      slotEnvelopeHash: slot.envelope_hash, slotStopped: false, tags: task.tags };
  }
  async claim(intent: { experimentId: string; taskArn: string; observedAt: number }) {
    assert.equal(intent.experimentId, this.scope.experimentId); this.taskScope(intent.taskArn);
    assert.ok(Number.isSafeInteger(intent.observedAt));
    try {
      await this.ddb.send(new PutCommand({ TableName: table, Item: {
        pk: `ADMISSION#${this.scope.experimentId}`, sk: 'INJECTION#ONCE', kind: 'INTERRUPTION_INTENT',
        task_arn: intent.taskArn, observed_at: intent.observedAt, envelope_hash: this.scope.envelopeHash },
        ConditionExpression: 'attribute_not_exists(pk)' }));
      return true;
    } catch (e) { if ((e as Error).name === 'ConditionalCheckFailedException') return false; throw e; }
  }
  async stop(arn: string) {
    this.taskScope(arn);
    const intent = await this.get(`ADMISSION#${this.scope.experimentId}`, 'INJECTION#ONCE');
    assert.equal(intent?.task_arn, arn); assert.equal(intent.envelope_hash, this.scope.envelopeHash);
    await this.ecs.send(new StopTaskCommand({ cluster: this.scope.clusterArn, task: arn, reason: 'Approved bounded interruption test' }));
    // Persist accepted response separately. Ambiguous stop/ack writes are not
    // retried and cannot be counted as proven injection by a resumed monitor.
    await this.ddb.send(new UpdateCommand({ TableName: table,
      Key: { pk: `ADMISSION#${this.scope.experimentId}`, sk: 'INJECTION#ONCE' },
      ConditionExpression: 'task_arn = :arn AND envelope_hash = :hash AND attribute_not_exists(stop_acknowledged_at)',
      UpdateExpression: 'SET stop_acknowledged_at = :now',
      ExpressionAttributeValues: { ':arn': arn, ':hash': this.scope.envelopeHash, ':now': this.clock() } }));
  }
  /** Failure/deadline cleanup pass, explicitly separate from one injection.
   * Caller polls read-only until STOPPED and active0; never releases slots itself.
   * An uncertain mutation stops this pass. Never retry automatically.
   */
  async cleanupPass() {
    const state = await this.state(), workflow = await this.workflow();
    if (workflow.status === 'SUCCEEDED') return 'success-preserved';
    if (!state.cancelled) await this.ddb.send(new UpdateCommand({ TableName: table,
      Key: { pk: `ADMISSION#${this.scope.experimentId}`, sk: 'STATE' },
      ConditionExpression: 'envelope_hash = :hash', UpdateExpression: 'SET cancelled = :true',
      ExpressionAttributeValues: { ':hash': this.scope.envelopeHash, ':true': true } }));
    for (const slot of await this.slots()) {
      if (!slot.task_arn) continue; // Reserved/unattached remains UNKNOWN, never release.
      const task = await this.task(slot);
      if (task.lastStatus !== 'STOPPED' && task.desiredStatus !== 'STOPPED')
        await this.ecs.send(new StopTaskCommand({ cluster: this.scope.clusterArn, task: slot.task_arn, reason: 'Bounded interruption cleanup' }));
    }
    if (workflow.status === 'RUNNING') await this.sfn.send(new StopExecutionCommand({ executionArn: this.workflowArn, error: 'BoundedInterruptionCleanup' }));
    return 'cleanup-requested';
  }
}
export class InterruptionNotReady extends Error { constructor() { super('No eligible active partition snapshot'); this.name = 'InterruptionNotReady'; } }
