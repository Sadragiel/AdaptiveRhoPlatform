import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { WorkIdentity, workKey } from './cloud-worker-contract.js';
import { ArtifactReference } from './cloud-worker-transports.js';

export interface Lease { owner: string; fence: number }
export class LeaseTransport {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly partition?: 0 | 1) {
    if (table !== 'adaptive-rho-dev-control-metadata') throw new Error('unapproved lease table');
    if (partition !== undefined && partition !== 0 && partition !== 1) throw new Error('invalid partition lease');
  }
  private key(work: WorkIdentity) { return { pk: `EXPERIMENT#${work.experimentId}`, sk: `WORK#${workKey(work)}${this.partition === undefined ? '' : `#PARTITION#${this.partition}`}` }; }
  private checkTime(now: number) { if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - 60) throw new Error('invalid lease time'); }
  private checkLease(lease: Lease) {
    if (!/^[a-f0-9-]{36}$/.test(lease.owner) || !Number.isSafeInteger(lease.fence) || lease.fence < 1) throw new Error('invalid lease');
  }
  private admission(work: WorkIdentity) {
    workKey(work);
    return { ConditionCheck: { TableName: this.table, Key: { pk: `EXPERIMENT#${work.experimentId}`, sk: 'METADATA' },
      ConditionExpression: '#status = :expected AND configuration_hash = :hash',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':expected': `${work.taskClass.toUpperCase()}_QUEUED`, ':hash': work.configurationHash } } };
  }
  async claim(work: WorkIdentity, owner: string, now: number, maximumAttempts: number): Promise<Lease> {
    this.checkTime(now); this.checkLease({ owner, fence: 1 });
    if (!Number.isSafeInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > 3) throw new Error('invalid attempt limit');
    await this.client.send(new TransactWriteCommand({ TransactItems: [this.admission(work), { Update: {
      TableName: this.table, Key: this.key(work),
      ConditionExpression: 'attribute_not_exists(pk) OR (#status = :running AND #expires <= :now AND #fence < :maximum)',
      UpdateExpression: 'SET #status = :running, #owner = :owner, #expires = :expires, #fence = if_not_exists(#fence, :zero) + :one',
      ExpressionAttributeNames: { '#status': 'status', '#owner': 'owner', '#expires': 'lease_expires', '#fence': 'fence' },
      ExpressionAttributeValues: { ':running': 'RUNNING', ':now': now, ':maximum': maximumAttempts,
        ':owner': owner, ':expires': now + 60, ':zero': 0, ':one': 1 }
    } }] }));
    // An uncertain transaction response must be reconciled, not blindly retried.
    const state = await this.inspect(work);
    if (!state || state.owner !== owner || state.status !== 'RUNNING' || state.lease_expires <= now) throw new Error('lease claim lost; reconcile before retry');
    const lease = { owner, fence: state.fence }; this.checkLease(lease); return lease;
  }
  async inspect(work: WorkIdentity): Promise<Record<string, any> | undefined> {
    const result = await this.client.send(new GetCommand({ TableName: this.table, Key: this.key(work), ConsistentRead: true }));
    return result.Item;
  }
  private async mutate(work: WorkIdentity, lease: Lease, now: number, artifact?: ArtifactReference): Promise<void> {
    this.checkTime(now); this.checkLease(lease);
    if (artifact && (!/^sha256:[a-f0-9]{64}$/.test(artifact.sha256)
      || artifact.key !== `${workKey(work)}/objects/${artifact.sha256.slice(7)}` || !artifact.versionId || artifact.versionId === 'null'
      || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || artifact.bytes > 16 * 1024 * 1024)) throw new Error('invalid completion artifact');
    const names: Record<string, string> = { '#status': 'status', '#owner': 'owner', '#expires': 'lease_expires', '#fence': 'fence' };
    const values: Record<string, any> = { ':running': 'RUNNING', ':owner': lease.owner, ':fence': lease.fence, ':now': now };
    let update: string;
    if (artifact) { names['#result'] = 'result'; values[':complete'] = 'COMPLETE'; values[':result'] = artifact;
      update = 'SET #status = :complete, #result = :result';
    } else { values[':expires'] = now + 60; update = 'SET #expires = :expires'; }
    await this.client.send(new TransactWriteCommand({ TransactItems: [this.admission(work), { Update: {
      TableName: this.table, Key: this.key(work), UpdateExpression: update,
      ConditionExpression: '#status = :running AND #owner = :owner AND #fence = :fence AND #expires > :now',
      ExpressionAttributeNames: names, ExpressionAttributeValues: values
    } }] }));
  }
  heartbeat(work: WorkIdentity, lease: Lease, now: number) { return this.mutate(work, lease, now); }
  complete(work: WorkIdentity, lease: Lease, now: number, artifact: ArtifactReference) { return this.mutate(work, lease, now, artifact); }
}
