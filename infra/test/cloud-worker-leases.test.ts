import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { WorkIdentity } from '../lib/cloud-worker-contract.js';
const work: WorkIdentity = { experimentId: 'lease-test', taskClass: 'execution', configurationHash: `sha256:${'a'.repeat(64)}` };
const owner = '11111111-1111-4111-8111-111111111111';
function mock() {
  const calls: any[] = [];
  const client = { async send(c: any) { calls.push(c.input); return c.constructor.name === 'GetCommand'
    ? { Item: { owner, fence: 2, status: 'RUNNING', lease_expires: 1060 } } : {}; } } as unknown as DynamoDBDocumentClient;
  return { calls, client, adapter: new LeaseTransport(client, 'adaptive-rho-dev-control-metadata') };
}
test('claim transaction checks current stage/hash and bounded expiry takeover, then strong read', async () => {
  const { calls, adapter } = mock();
  assert.deepEqual(await adapter.claim(work, owner, 1000, 3), { owner, fence: 2 });
  const [admission, update] = calls[0].TransactItems;
  assert.equal(admission.ConditionCheck.ExpressionAttributeValues[':expected'], 'EXECUTION_QUEUED');
  assert.equal(admission.ConditionCheck.ExpressionAttributeValues[':hash'], work.configurationHash);
  assert.match(update.Update.ConditionExpression, /#expires <= :now AND #fence < :maximum/);
  assert.match(update.Update.UpdateExpression, /if_not_exists/);
  assert.equal(calls[1].ConsistentRead, true);
});
test('heartbeat and completion both require owner, fence, unexpired lease and active experiment', async () => {
  const { calls, adapter } = mock(), lease = { owner, fence: 2 };
  await adapter.heartbeat(work, lease, 1000);
  const artifact = { key: `jobs/execution/lease-test/${'a'.repeat(64)}/objects/${'b'.repeat(64)}`,
    versionId: 'v1', sha256: `sha256:${'b'.repeat(64)}`, bytes: 20 };
  await adapter.complete(work, lease, 1000, artifact);
  for (const call of calls) {
    assert.equal(call.TransactItems.length, 2);
    assert.match(call.TransactItems[1].Update.ConditionExpression, /#owner = :owner AND #fence = :fence AND #expires > :now/);
  }
  assert.equal(calls[1].TransactItems[1].Update.ExpressionAttributeValues[':complete'], 'COMPLETE');
});
test('invalid requests never reach DynamoDB; conditional/uncertain failures propagate', async () => {
  const { calls, adapter, client } = mock();
  await assert.rejects(adapter.claim(work, owner, 1000, 4));
  await assert.rejects(adapter.heartbeat(work, { owner, fence: 0 }, 1000));
  assert.equal(calls.length, 0);
  client.send = (async () => { throw new Error('TransactionCanceledException'); }) as any;
  await assert.rejects(adapter.claim(work, owner, 1000, 3), /TransactionCanceled/);
});
