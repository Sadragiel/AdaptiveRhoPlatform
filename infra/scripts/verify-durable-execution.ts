import assert from 'node:assert/strict';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { setTimeout as delay } from 'node:timers/promises';
import { DynamoDBDocumentClient, PutCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Admission, DurableAdmission } from '../lib/durable-execution.js';
import { InputRegistry } from '../lib/cloud-worker-inputs.js';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { workKey } from '../lib/cloud-worker-contract.js';

async function main() {
  const [endpoint, evidencePath, mode = 'create'] = process.argv.slice(2);
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint ?? '') || !evidencePath) throw new Error('explicit loopback endpoint and evidence path required');
  const client = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  const doc = DynamoDBDocumentClient.from(client), ledger = new DurableAdmission(doc);
  for (let attempt = 0; ; attempt++) {
    try { await client.send(new ListTablesCommand({ Limit: 1 })); break; }
    catch (error) { if (attempt >= 20) throw error; await delay(250); }
  }
  const table = 'adaptive-rho-dev-control-metadata';
  if (mode === 'resume') {
    const row = await ledger.inspect('durable-race'); assert.equal(row.cancelled, true); assert.equal(row.starts, 3);
    await assert.rejects(ledger.reserve('durable-race', randomUUID(), 1000));
    await writeFile(evidencePath, JSON.stringify({ status: 'passed', persistence_after_container_restart: true, aws_calls: false }, null, 2));
    client.destroy(); console.log('DURABLE_RESTART_VERIFIED'); return;
  }
  await client.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
  const admission: Admission = { work: { experimentId: 'durable-race', taskClass: 'execution', configurationHash: `sha256:${'a'.repeat(64)}` },
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
      maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60, vcpu: 1, memoryGiB: 2,
      overheadMicroUsd: 100000, maximumMicroUsd: 1000000 },
    rates: { id: 'synthetic-local-test', validUntilEpochSeconds: 5000, cpuMicroUsdPerSecond: 12,
      memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 }, deadline: 4500, month: '1970-01',
    clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution' };
  await ledger.register(admission, 1000);
  await assert.rejects(ledger.reserve('durable-race', randomUUID(), 1000));
  await ledger.recordHeartbeat(1000);
  await assert.rejects(ledger.register(admission, 1000));
  const month = await doc.send(new GetCommand({ TableName: table, Key: { pk: 'MONTH#1970-01', sk: 'EXECUTION_RESERVATIONS' } }));
  assert.equal(month.Item!.reserved_micro_usd, 122680);
  const tokens = Array.from({ length: 8 }, () => randomUUID());
  const race = await Promise.allSettled(tokens.map(token => ledger.reserve('durable-race', token, 1000)));
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 2);
  const used = tokens.filter((_, i) => race[i].status === 'fulfilled');
  const other = { ...admission, work: { ...admission.work, experimentId: 'other-experiment' } };
  await ledger.register(other, 1000);
  await assert.rejects(ledger.reserve(other.work.experimentId, randomUUID(), 1000));
  assert.equal((await ledger.inspect(other.work.experimentId)).starts, 0);
  const task = 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + 'c'.repeat(32);
  await ledger.attach('durable-race', used[0], task);
  await ledger.releaseStopped('durable-race', used[0], task);
  await assert.rejects(ledger.releaseStopped('durable-race', used[0], task));
  await ledger.reserve('durable-race', randomUUID(), 1000);
  assert.equal((await ledger.inspect('durable-race')).starts, 3);
  await ledger.latch('durable-race'); await assert.rejects(ledger.reserve('durable-race', randomUUID(), 1000));
  assert.equal(await ledger.stopIntent('durable-race', task, 1000), 1000);
  assert.equal(await ledger.stopIntent('durable-race', task, 2000), 1000);
  // Exhaust the monthly ledger explicitly, then prove failed registration is atomic.
  await doc.send(new UpdateCommand({ TableName: table, Key: { pk: 'MONTH#1970-01', sk: 'EXECUTION_RESERVATIONS' },
    UpdateExpression: 'SET reserved_micro_usd = :max', ExpressionAttributeValues: { ':max': 4000000 } }));
  await assert.rejects(ledger.register({ ...admission, work: { ...admission.work, experimentId: 'over-budget' } }, 1000));
  await assert.rejects(ledger.inspect('over-budget'));
  const work = { ...admission.work, experimentId: 'lease-race' };
  await doc.send(new PutCommand({ TableName: table, Item: { pk: 'EXPERIMENT#lease-race', sk: 'METADATA',
    status: 'EXECUTION_QUEUED', configuration_hash: work.configurationHash } }));
  const registry = new InputRegistry(doc, table), leases = new LeaseTransport(doc, table);
  const artifact = { key: `${workKey(work)}/objects/${'d'.repeat(64)}`, sha256: `sha256:${'d'.repeat(64)}`, bytes: 1, versionId: 'local-v1' };
  await registry.bind(work, artifact); assert.deepEqual(await registry.resolve(work), artifact);
  await assert.rejects(registry.bind(work, artifact));
  const claims = await Promise.allSettled(Array.from({ length: 8 }, () => leases.claim(work, randomUUID(), 1000, 3)));
  assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
  const original = (claims.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
  const successor = await leases.claim(work, randomUUID(), 1061, 3); assert.equal(successor.fence, 2);
  await assert.rejects(leases.complete(work, original, 1062, artifact));
  await leases.complete(work, successor, 1062, artifact);
  await assert.rejects(leases.claim(work, randomUUID(), 1200, 3));
  await writeFile(evidencePath, JSON.stringify({ status: 'passed', execution: 'real-local-dynamodb-transactions',
    concurrent_launch_attempts: 8, admitted: 2, maximum_starts: 3, conditional_lease_claims: 8, successful_claims: 1,
    stale_fence_rejected: true, cancelled_launch_rejected: true, monthly_exhaustion_atomic: true,
    duplicate_release_rejected: true, registration_immutable: true, aws_calls: false }, null, 2));
  client.destroy(); console.log('DURABLE_EXECUTION_VERIFIED');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
