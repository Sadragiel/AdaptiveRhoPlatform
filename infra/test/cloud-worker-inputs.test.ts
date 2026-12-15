import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { InputRegistry } from '../lib/cloud-worker-inputs.js';
import { WorkIdentity, workKey } from '../lib/cloud-worker-contract.js';
const work: WorkIdentity = { experimentId: 'input-test', taskClass: 'execution', configurationHash: `sha256:${'a'.repeat(64)}` };
const artifact = { key: `${workKey(work)}/objects/${'b'.repeat(64)}`, versionId: 'v1', sha256: `sha256:${'b'.repeat(64)}`, bytes: 25 };
function fixture() {
  const calls: any[] = [];
  const metadata = { status: 'EXECUTION_QUEUED', configuration_hash: work.configurationHash };
  const input = { pk: 'EXPERIMENT#input-test', sk: `INPUT#${workKey(work)}`, schema_version: '1.0.0',
    experiment_id: work.experimentId, task_class: work.taskClass, configuration_hash: work.configurationHash, artifact };
  const client = { async send(command: any) { calls.push(command);
    return { Responses: [{ Item: metadata }, { Item: input }] }; } } as unknown as DynamoDBDocumentClient;
  return { calls, metadata, input, client, registry: new InputRegistry(client, 'adaptive-rho-dev-control-metadata') };
}
test('binding is conditional, scoped and forbidden once any work lease exists', async () => {
  const f = fixture(); await f.registry.bind(work, artifact);
  const items = f.calls[0].input.TransactItems;
  assert.equal(items.length, 3);
  assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':queued'], 'EXECUTION_QUEUED');
  assert.equal(items[1].ConditionCheck.Key.sk, `WORK#${workKey(work)}`);
  assert.equal(items[1].ConditionCheck.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal(items[2].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.deepEqual(items[2].Put.Item.artifact, artifact);
});
test('resolve reads metadata and pinned input in one transactional snapshot', async () => {
  const f = fixture(); assert.deepEqual(await f.registry.resolve(work), artifact);
  assert.equal(f.calls[0].constructor.name, 'TransactGetCommand');
  assert.equal(f.calls[0].input.TransactItems.length, 2);
});
test('cancelled metadata, changed identity and corrupt references fail closed', async () => {
  const cancelled = fixture(); cancelled.metadata.status = 'CANCELLED';
  await assert.rejects(cancelled.registry.resolve(work));
  const changed = fixture(); changed.input.configuration_hash = `sha256:${'c'.repeat(64)}`;
  await assert.rejects(changed.registry.resolve(work));
  const corrupt = fixture(); corrupt.input.artifact = { ...artifact, versionId: 'null' };
  await assert.rejects(corrupt.registry.resolve(work));
  const absent = fixture(); absent.client.send = (async () => ({})) as any;
  await assert.rejects(absent.registry.resolve(work));
});
test('invalid and cross-stage references are rejected before I/O', async () => {
  const f = fixture();
  for (const ref of [{ ...artifact, bytes: 0 }, { ...artifact, versionId: '' },
    { ...artifact, key: artifact.key.replace('/execution/', '/selection/') }, { ...artifact, command: 'bad' }])
    await assert.rejects(f.registry.bind(work, ref));
  assert.equal(f.calls.length, 0);
});
test('uncertain write or read failure is surfaced without blind retry', async () => {
  const f = fixture(); let attempts = 0;
  f.client.send = (async () => { attempts++; throw new Error('unavailable'); }) as any;
  await assert.rejects(f.registry.bind(work, artifact)); assert.equal(attempts, 1);
  await assert.rejects(f.registry.resolve(work)); assert.equal(attempts, 2);
});
