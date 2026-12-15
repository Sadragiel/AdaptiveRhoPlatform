import assert from 'node:assert/strict';
import { PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { StopTaskCommand } from '@aws-sdk/client-ecs';
import { InterruptionReadiness } from '../../lib/interruption-readiness.js';
import { InterruptionAws, InterruptionNotReady } from './interruption-aws.js';
import type { InterruptScope } from './interruption-guard.js';
import { ReadyIntent, ReadySnapshot, readySpecHash, readyTarget, validateReadyScope } from './ready-interruption-guard.js';

type Port = { send(command: any): Promise<any> };
const table = 'adaptive-rho-dev-control-metadata';
/** Separate ready-test adapter. Caller supplies maxAttempts:1 clients.
 * No client creation, RunTask, lease release, or automatic mutation retry.
 * The old worker5 adapter keeps its default validator and behavior.
 */
export class ReadyInterruptionAws extends InterruptionAws {
  constructor(scope: InterruptScope, ddb: Port, ecs: Port, sfn: Port, clock: () => number) {
    super(scope, ddb, ecs, sfn, clock, validateReadyScope);
  }
  override async inspect(): Promise<ReadySnapshot> {
    const base = await super.inspect();
    const lease = await this.get(`EXPERIMENT#${this.scope.experimentId}`,
      `WORK#jobs/execution/${this.scope.experimentId}/${this.scope.configurationHash.slice(7)}#PARTITION#0`);
    if (!lease) throw new InterruptionNotReady();
    const ready = await new InterruptionReadiness(this.ddb).read({ work: {
      taskClass: 'execution', experimentId: this.scope.experimentId, configurationHash: this.scope.configurationHash
    }, specSha256: readySpecHash });
    // Preserve the START time of the entire observation; slow reads go stale.
    return { ...base, leaseOwner: lease.owner, leaseFence: lease.fence, leaseStatus: lease.status,
      leaseExpires: lease.lease_expires, partitionComplete: lease.status === 'COMPLETE', ready };
  }
  override async claim(intent: ReadyIntent): Promise<boolean> {
    assert.equal(intent.experimentId, this.scope.experimentId); this.taskScope(intent.taskArn);
    assert.equal(intent.specSha256, readySpecHash);
    assert.match(intent.leaseOwner, /^[a-f0-9-]{36}$/);
    assert.ok(Number.isSafeInteger(intent.observedAt) && Number.isSafeInteger(intent.windowEnd));
    const now = this.clock();
    assert.ok(now >= intent.observedAt && now - intent.observedAt <= 5 && intent.windowEnd > now + 15);
    try {
      await this.ddb.send(new PutCommand({ TableName: table, Item: {
        pk: `ADMISSION#${this.scope.experimentId}`, sk: 'INJECTION#ONCE', kind: 'READY_INTERRUPTION_INTENT_V1',
        task_arn: intent.taskArn, observed_at: intent.observedAt, envelope_hash: this.scope.envelopeHash,
        spec_sha256: intent.specSha256, lease_owner: intent.leaseOwner, window_end: intent.windowEnd
      }, ConditionExpression: 'attribute_not_exists(pk)' }));
      return true;
    } catch (e) {
      if ((e as Error).name === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  }
  override async stop(arn: string) {
    this.taskScope(arn);
    const intent = await this.get(`ADMISSION#${this.scope.experimentId}`, 'INJECTION#ONCE');
    assert.equal(intent?.kind, 'READY_INTERRUPTION_INTENT_V1');
    assert.equal(intent.task_arn, arn); assert.equal(intent.envelope_hash, this.scope.envelopeHash);
    assert.equal(intent.spec_sha256, readySpecHash);
    assert.equal(intent.stop_requested_at, undefined, 'never retry an attempted stop');
    assert.equal(intent.stop_acknowledged_at, undefined);
    const fresh = await this.inspect(), now = this.clock();
    assert.equal(readyTarget(this.scope, fresh, now), arn, 'target no longer ready');
    assert.equal(fresh.leaseOwner, intent.lease_owner); assert.equal(fresh.ready!.window_end, intent.window_end);
    const key = { pk: `ADMISSION#${this.scope.experimentId}`, sk: 'INJECTION#ONCE' };
    // Persist BEFORE the network call. An uncertain response cannot authorize
    // another StopTask after restart. A request marker is not acknowledgement.
    await this.ddb.send(new UpdateCommand({ TableName: table, Key: key,
      ConditionExpression: 'task_arn = :arn AND envelope_hash = :hash AND spec_sha256 = :spec AND attribute_not_exists(stop_requested_at)',
      UpdateExpression: 'SET stop_requested_at = :now', ExpressionAttributeValues: {
        ':arn': arn, ':hash': this.scope.envelopeHash, ':spec': readySpecHash, ':now': now
      } }));
    // Do not issue a late stop after an unexpectedly slow journal write.
    assert.ok(this.clock() - now <= 5 && this.clock() < intent.window_end - 15, 'stop journal became stale');
    await this.ecs.send(new StopTaskCommand({ cluster: this.scope.clusterArn, task: arn,
      reason: 'Approved bounded ready-window interruption test' }));
    await this.ddb.send(new UpdateCommand({ TableName: table, Key: key,
      ConditionExpression: 'task_arn = :arn AND envelope_hash = :hash AND stop_requested_at = :requested AND attribute_not_exists(stop_acknowledged_at)',
      UpdateExpression: 'SET stop_acknowledged_at = :now', ExpressionAttributeValues: {
        ':arn': arn, ':hash': this.scope.envelopeHash, ':requested': now, ':now': this.clock()
      } }));
  }
}
