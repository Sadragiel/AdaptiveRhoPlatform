import assert from 'node:assert/strict';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { WorkIdentity, workKey } from './cloud-worker-contract.js';
import { Lease } from './cloud-worker-leases.js';

export interface ReadyScope { work: WorkIdentity; specSha256: string }
export interface ReadyRecord { owner: string; fence: number; spec_sha256: string; ready_at: number; window_end: number }
const table = 'adaptive-rho-dev-control-metadata';
function scopeKey(scope: ReadyScope) {
  workKey(scope.work);
  assert.equal(scope.work.taskClass, 'execution');
  assert.match(scope.work.experimentId, /^step14b-interrupt-[a-z0-9-]{1,50}$/);
  assert.match(scope.specSha256, /^sha256:[a-f0-9]{64}$/);
  return { pk: `EXPERIMENT#${scope.work.experimentId}`, sk: 'INTERRUPTION#READY#0' };
}
/** Immutable once-only readiness; no client creation, no retries or lease changes. */
export class InterruptionReadiness {
  constructor(private readonly client: { send(command: any): Promise<any> }) {}
  async publish(scope: ReadyScope, lease: Lease, now: number, windowEnd: number) {
    const key = scopeKey(scope);
    assert.match(lease.owner, /^[a-f0-9-]{36}$/); assert.equal(lease.fence, 1);
    assert.ok(Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(windowEnd)
      && windowEnd > now && windowEnd - now <= 120);
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: table, Key: { pk: key.pk, sk: 'METADATA' },
        ConditionExpression: '#s = :queued AND configuration_hash = :hash',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':queued': 'EXECUTION_QUEUED', ':hash': scope.work.configurationHash } } },
      { ConditionCheck: { TableName: table, Key: { pk: key.pk, sk: `WORK#${workKey(scope.work)}#PARTITION#0` },
        ConditionExpression: '#s = :running AND #o = :owner AND fence = :one AND lease_expires > :now',
        ExpressionAttributeNames: { '#s': 'status', '#o': 'owner' },
        ExpressionAttributeValues: { ':running': 'RUNNING', ':owner': lease.owner, ':one': 1, ':now': now } } },
      { Put: { TableName: table, Item: { ...key, kind: 'INTERRUPTION_READY_V1', configuration_hash: scope.work.configurationHash,
        spec_sha256: scope.specSha256, owner: lease.owner, fence: 1, ready_at: now, window_end: windowEnd },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ] }));
  }
  async read(scope: ReadyScope): Promise<ReadyRecord | undefined> {
    const r = (await this.client.send(new GetCommand({ TableName: table, Key: scopeKey(scope), ConsistentRead: true }))).Item;
    if (!r) return undefined;
    assert.equal(r.kind, 'INTERRUPTION_READY_V1'); assert.equal(r.configuration_hash, scope.work.configurationHash);
    assert.equal(r.spec_sha256, scope.specSha256); assert.equal(r.fence, 1);
    assert.match(r.owner, /^[a-f0-9-]{36}$/);
    assert.ok(Number.isSafeInteger(r.ready_at) && r.ready_at >= 0 && Number.isSafeInteger(r.window_end)
      && r.window_end > r.ready_at && r.window_end - r.ready_at <= 120);
    return r;
  }
}
/** Still requires exact ECS mapping/tag/image checks by the injector. */
export function readyForInterruption(ready: ReadyRecord | undefined, lease: Record<string, any> | undefined,
  now: number, specSha256: string): boolean {
  assert.ok(Number.isSafeInteger(now) && now >= 0);
  return !!ready && ready.spec_sha256 === specSha256 && ready.fence === 1
    && Number.isSafeInteger(ready.ready_at) && ready.ready_at <= now
    && Number.isSafeInteger(ready.window_end) && ready.window_end > now + 15 && ready.window_end - ready.ready_at <= 120
    && lease?.status === 'RUNNING' && lease.owner === ready.owner && lease.fence === 1
    && Number.isSafeInteger(lease.lease_expires) && lease.lease_expires > now;
}
