import assert from 'node:assert/strict';
import { DynamoDBClient, CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { InputRegistry } from '../lib/cloud-worker-inputs.js';
import { processDelivery, workerFailureRecord } from '../lib/cloud-worker-runner.js';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
async function main() {
  const endpoint = process.argv[2];
  assert.match(endpoint ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  const doc = DynamoDBDocumentClient.from(raw), table = 'adaptive-rho-dev-control-metadata';
  try {
    await raw.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
    const work = { experimentId: `local-partitions-${randomUUID()}`, taskClass: 'execution' as const,
      configurationHash: `sha256:${'a'.repeat(64)}` };
    const bytes = Buffer.from('local-transport-fixture'), hash = contentHash(bytes);
    const ref = { key: `${workKey(work)}/objects/${hash.slice(7)}`, versionId: 'local-v1', sha256: hash, bytes: bytes.length };
    await doc.send(new PutCommand({ TableName: table, Item: { pk: `EXPERIMENT#${work.experimentId}`, sk: 'METADATA',
      status: 'EXECUTION_QUEUED', configuration_hash: work.configurationHash } }));
    const registry = new InputRegistry(doc, table); await registry.bind(work, ref);
    for (const partition of [0, 1] as const) {
      const leases = new LeaseTransport(doc, table, partition);
      const result = await processDelivery({ message: { ...work, taskToken: 'local-no-callback' },
        receiptHandle: 'local-no-queue' }, {
        leases, resolveInput: w => registry.resolve(w),
        artifacts: { async get() { return bytes; }, async put() { return ref; } },
        callbacks: { async heartbeat() {}, async complete() {} },
        queue: { async heartbeat() {}, async acknowledge() {} },
        handlers: { async execution(input) { assert.deepEqual(input, bytes); return bytes; } }
      }, { owner: randomUUID(), maximumAttempts: 3, timeoutMilliseconds: 10000, heartbeatMilliseconds: 1000 });
      assert.equal(result, 'completed'); assert.equal((await leases.inspect(work))?.status, 'COMPLETE');
    }
    console.log('LOCAL_PARTITION_TRANSPORTS_PASS: real DynamoDB claim/heartbeat/registry/complete; S3 and scientific handler are stubs; no AWS calls');
  } finally { raw.destroy(); }
}
main().catch(error => { console.error(JSON.stringify(workerFailureRecord(error))); process.exitCode = 1; });
