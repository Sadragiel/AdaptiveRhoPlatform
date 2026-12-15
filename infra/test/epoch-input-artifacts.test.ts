import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { EpochInputArtifacts } from '../lib/epoch-input-artifacts.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { fixture, encode } from './epoch-result-fixture.js';

function setup() {
  const f = fixture(), { resultSha256: _, ...e } = f.expected, canonical = JSON.stringify(e);
  const expected = { version: '14B.expected-result.1', canonical, sha256: contentHash(Buffer.from(canonical)) };
  const state = { puts: 0, writes: 0, corrupt: false, lostUpload: false, lostCommit: false, cancel: false, now: 1000 };
  let row: any, saved: Buffer | undefined;
  const doc = { async send(c: any) {
    if (!c.input.TransactItems) return { Item: c.input.Key.sk.startsWith('EXPECTED') ? expected : row };
    state.writes++;
    const items = c.input.TransactItems;
    assert.equal(items.length, 5); assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':false'], false);
    assert.match(items[1].ConditionCheck.ConditionExpression, /attribute_not_exists\(task_arn\)/);
    if (state.cancel || row) throw new Error('conditional rejection');
    row = structuredClone(items.at(-1).Put.Item);
    if (state.lostCommit) throw new Error('lost pin response');
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const client = { async send(c: any) {
    if (c.constructor.name === 'PutObjectCommand') {
      state.puts++; saved = Buffer.from(c.input.Body);
      if (state.lostUpload) throw new Error('lost upload');
      return { VersionId: 'test-v1' };
    }
    assert.equal(c.input.VersionId, 'test-v1');
    return { VersionId: 'test-v1', Body: (async function* () { yield state.corrupt ? Buffer.from('bad') : saved!; })() };
  } } as unknown as S3Client;
  const store = new EpochResultStore(doc, 'local-table');
  return { f, state, store, row: () => row, service: new EpochInputArtifacts(store, new ArtifactTransport(client, 'local-bucket'), () => state.now) };
}
test('input publication pins exact version and read-only load verifies expected input', async () => {
  const f = setup(), input = encode(f.f.input), token = f.f.expected.launchToken;
  const ref = await f.service.publish('root', token, input);
  const loaded = await f.service.load('root', token);
  assert.deepEqual(loaded.ref, ref); assert.deepEqual(loaded.bytes, input);
  assert.equal(f.state.puts, 1); assert.equal(f.state.writes, 1);
});
test('wrong input, failed upload and corrupt readback cannot pin', async () => {
  const f = setup(), token = f.f.expected.launchToken;
  await assert.rejects(f.service.publish('root', token, Buffer.from('{}'))); assert.equal(f.state.puts, 0);
  for (const flag of ['lostUpload', 'corrupt'] as const) {
    const g = setup(); g.state[flag] = true;
    await assert.rejects(g.service.publish('root', token, encode(g.f.input))); assert.equal(g.state.writes, 0);
  }
});
test('lost commit recovers read-only; modified persisted reference or stored bytes reject', async () => {
  const f = setup(), token = f.f.expected.launchToken; f.state.lostCommit = true;
  await assert.rejects(f.service.publish('root', token, encode(f.f.input)), /lost pin/);
  assert.deepEqual((await f.service.load('root', token)).bytes, encode(f.f.input));
  assert.equal(f.state.writes, 1); assert.equal(f.state.puts, 1);
  f.state.corrupt = true; await assert.rejects(f.service.load('root', token)); f.state.corrupt = false;
  f.row().canonical += ' '; await assert.rejects(f.service.load('root', token), /corrupt/);
});
test('cancelled or expired pin leaves no accepted reference; caller mutation is isolated', async () => {
  for (const expired of [true, false]) {
    const f = setup(); f.state.now = expired ? 2000 : 1000; f.state.cancel = !expired;
    await assert.rejects(f.service.publish('root', f.f.expected.launchToken, encode(f.f.input)));
    assert.equal(f.row(), undefined);
  }
  const f = setup(), bytes = encode(f.f.input);
  const pending = f.service.publish('root', f.f.expected.launchToken, bytes); bytes.fill(0); await pending;
  assert.deepEqual((await f.service.load('root', f.f.expected.launchToken)).bytes, encode(f.f.input));
});
