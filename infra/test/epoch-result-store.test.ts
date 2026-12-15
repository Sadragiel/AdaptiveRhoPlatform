import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const token = '11111111-1111-4111-8111-111111111111';
test('result store rejects invalid keys before IO and missing expectations without writes', async () => {
  let calls = 0;
  const doc = { async send(command: any) { calls++; assert.equal(command.input.ConsistentRead, true); assert.equal(command.input.TransactItems, undefined); return {}; } } as unknown as DynamoDBDocumentClient;
  const store = new EpochResultStore(doc, 'local-table');
  await assert.rejects(store.inspect('../escape', token)); assert.equal(calls, 0);
  await assert.rejects(store.inspect('root', token + '\n')); assert.equal(calls, 0);
  await assert.rejects(store.inspect('root', token), /absent/); assert.equal(calls, 1);
});
test('corrupted expectation hash and accepted identity mismatch cannot reconcile', async () => {
  let row: any = { version: '14B.expected-result.1', canonical: '{}', sha256: 'bad' };
  const doc = { async send(command: any) {
    return { Item: command.input.Key.sk.startsWith('EXPECTED') ? row : { version: '14B.accepted-result.1', expectation_hash: 'wrong' } };
  } } as unknown as DynamoDBDocumentClient;
  const store = new EpochResultStore(doc, 'local-table');
  await assert.rejects(store.inspect('root', token), /corrupt/);
  const canonical = JSON.stringify({ rootAdmissionId: 'root', launchToken: token });
  row = { version: '14B.expected-result.1', canonical, sha256: contentHash(Buffer.from(canonical)) };
  await assert.rejects(store.inspect('root', token));
});

test('send claim rejects expired, mismatched and noncanonical evidence before IO', async () => {
  let calls = 0;
  const doc = { async send() { calls++; throw new Error('unexpected IO'); } } as unknown as DynamoDBDocumentClient;
  const store = new EpochResultStore(doc, 'local-table');
  const intent = JSON.stringify({ cluster: 'cluster', task_definition: 'definition', deadline: 1001 });
  const sdk = { cluster: 'cluster', taskDefinition: 'definition', clientToken: token, startedBy: token, count: 1, launchType: 'FARGATE' };
  const hash = 'sha256:' + 'a'.repeat(64);
  await assert.rejects(store.claimDispatch('root', token, intent, JSON.stringify(sdk), hash, 1001), /expired/);
  await assert.rejects(store.claimDispatch('root', token, intent, JSON.stringify({ ...sdk, count: 2 }), hash, 1000), /mismatch/);
  await assert.rejects(store.claimDispatch('root', token, intent, JSON.stringify(sdk) + ' ', hash, 1000), /evidence/);
  await assert.rejects(store.claimDispatch('root', token, intent, JSON.stringify(sdk), 'bad', 1000), /evidence/);
  assert.equal(calls, 0);
});
