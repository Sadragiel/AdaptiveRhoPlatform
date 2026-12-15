import { DynamoDBDocumentClient, TransactGetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { WorkIdentity, workKey } from './cloud-worker-contract.js';
import { ArtifactReference } from './cloud-worker-transports.js';

function reference(work: WorkIdentity, value: unknown): ArtifactReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid registered input');
  const r = value as ArtifactReference;
  if (Object.keys(r).sort().join(',') !== 'bytes,key,sha256,versionId'
    || typeof r.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(r.sha256)
    || r.key !== `${workKey(work)}/objects/${r.sha256.slice(7)}`
    || typeof r.versionId !== 'string' || !r.versionId || r.versionId === 'null' || r.versionId.length > 1024
    || !Number.isSafeInteger(r.bytes) || r.bytes < 1 || r.bytes > 16 * 1024 * 1024)
    throw new Error('invalid registered input');
  return { key: r.key, versionId: r.versionId, sha256: r.sha256, bytes: r.bytes };
}

/** Only a trusted submission/stage controller may bind. Workers receive resolve
 * capability only. No clients are constructed or AWS requests made on import. */
export class InputRegistry {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string) {
    if (table !== 'adaptive-rho-dev-control-metadata') throw new Error('unapproved input table');
  }
  private keys(work: WorkIdentity) {
    const key = workKey(work);
    return { metadata: { pk: `EXPERIMENT#${work.experimentId}`, sk: 'METADATA' },
      input: { pk: `EXPERIMENT#${work.experimentId}`, sk: `INPUT#${key}` },
      lease: { pk: `EXPERIMENT#${work.experimentId}`, sk: `WORK#${key}` } };
  }
  async bind(work: WorkIdentity, artifact: ArtifactReference): Promise<void> {
    const keys = this.keys(work), input = reference(work, artifact);
    // Immutable, including after completion: no overwrite/update/delete API.
    // Bind before any lease exists. Unknown transaction outcomes are reconciled
    // by the caller, never retried as an unconditional write.
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: this.table, Key: keys.metadata,
        ConditionExpression: '#s = :queued AND configuration_hash = :hash',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':queued': `${work.taskClass.toUpperCase()}_QUEUED`, ':hash': work.configurationHash } } },
      { ConditionCheck: { TableName: this.table, Key: keys.lease, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: { ...keys.input, schema_version: '1.0.0',
        experiment_id: work.experimentId, task_class: work.taskClass, configuration_hash: work.configurationHash, artifact: input },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ] }));
  }
  async resolve(work: WorkIdentity): Promise<ArtifactReference> {
    const keys = this.keys(work);
    // Transactional snapshot avoids mixing metadata and input from different reads.
    const response = await this.client.send(new TransactGetCommand({ TransactItems: [
      { Get: { TableName: this.table, Key: keys.metadata } }, { Get: { TableName: this.table, Key: keys.input } }
    ] }));
    const metadata = response.Responses?.[0]?.Item, input = response.Responses?.[1]?.Item;
    if (!metadata || metadata.status !== `${work.taskClass.toUpperCase()}_QUEUED`
      || metadata.configuration_hash !== work.configurationHash
      || !input || input.schema_version !== '1.0.0' || input.pk !== keys.input.pk || input.sk !== keys.input.sk
      || input.experiment_id !== work.experimentId || input.task_class !== work.taskClass
      || input.configuration_hash !== work.configurationHash) throw new Error('input registration absent or inactive');
    return reference(work, input.artifact);
  }
}
