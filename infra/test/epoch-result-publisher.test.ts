import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { EpochResultPublisher } from '../lib/epoch-result-publisher.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { fixture, encode } from './epoch-result-fixture.js';

function setup() {
  const f = fixture(), input = encode(f.input), output = encode(f.result);
  const { resultSha256: _, ...expected } = f.expected;
  const canonical = JSON.stringify(expected);
  const expectedRow = { version: '14B.expected-result.1', canonical, sha256: contentHash(Buffer.from(canonical)) };
  const state = { now: 1000, writes: 0, puts: 0, gets: 0, losePut: false, loseCommit: false, corrupt: false, rejectCommit: false };
  let accepted: any;
  const objects = new Map<string, Buffer>();
  const doc = { async send(command: any) {
    if (!command.input.TransactItems) return { Item: command.input.Key.sk.startsWith('EXPECTED') ? expectedRow : accepted };
    state.writes++;
    if (state.rejectCommit || accepted) throw new Error('conditional write rejected');
    accepted = structuredClone(command.input.TransactItems.at(-1).Put.Item);
    if (state.loseCommit) throw new Error('lost DB response');
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const s3 = { async send(command: any) {
    const p = command.input;
    if (command.constructor.name === 'PutObjectCommand') {
      state.puts++; assert.equal(p.IfNoneMatch, '*'); assert.equal(p.ServerSideEncryption, 'AES256');
      if (objects.has(p.Key)) throw Object.assign(new Error('already stored'), { name: 'PreconditionFailed' });
      objects.set(p.Key, Buffer.from(p.Body));
      if (state.losePut) throw new Error('lost S3 response');
      return { VersionId: 'local-v1' };
    }
    state.gets++; assert.ok(p.VersionId === undefined || p.VersionId === 'local-v1');
    const bytes = state.corrupt ? Buffer.from('corrupt') : objects.get(p.Key);
    if (!bytes) throw new Error('missing object');
    return { VersionId: 'local-v1', Body: (async function* () { yield bytes; })() };
  } } as unknown as S3Client;
  const store = new EpochResultStore(doc, 'local-table');
  const publisher = new EpochResultPublisher(store, new ArtifactTransport(s3, 'local-bucket'), () => state.now);
  return { ...f, input, output, state, store, publisher, objects, accepted: () => accepted };
}
test('publisher stores and re-reads pinned version before acceptance; reconciliation is read-only', async () => {
  const f = setup();
  const ref = await f.publisher.publish('root', f.expected.launchToken, f.input, f.output);
  assert.equal(ref.versionId, 'local-v1'); assert.equal(f.state.gets, 1); assert.equal(f.state.writes, 1);
  const result = await f.publisher.reconcile('root', f.expected.launchToken, f.input);
  assert.equal(result.verified.discreteLog, '203'); assert.deepEqual(result.artifact, ref);
  assert.equal(f.state.puts, 1); assert.equal(f.state.writes, 1);
});
test('invalid scientific output is rejected before artifact upload', async () => {
  const f = setup();
  await assert.rejects(f.publisher.publish('root', f.expected.launchToken, f.input, encode({ ...f.result, epoch_id: 'foreign' })));
  assert.equal(f.state.puts, 0); assert.equal(f.state.writes, 0);
});
test('bad stored bytes or upload response loss never accepts metadata or retries automatically', async () => {
  for (const flag of ['corrupt', 'losePut'] as const) {
    const f = setup(); f.state[flag] = true;
    await assert.rejects(f.publisher.publish('root', f.expected.launchToken, f.input, f.output));
    assert.equal(f.state.puts, 1); assert.equal(f.state.writes, 0); assert.equal(f.accepted(), undefined);
  }
});
test('lost DB response reconciles existing bytes without another write; corruption fails reconciliation', async () => {
  const f = setup(); f.state.loseCommit = true;
  await assert.rejects(f.publisher.publish('root', f.expected.launchToken, f.input, f.output), /lost DB/);
  assert.equal((await f.publisher.reconcile('root', f.expected.launchToken, f.input)).verified.knownAnswerMatched, true);
  assert.equal(f.state.puts, 1); assert.equal(f.state.writes, 1);
  f.state.corrupt = true;
  await assert.rejects(f.publisher.reconcile('root', f.expected.launchToken, f.input));
  assert.equal(f.state.puts, 1); assert.equal(f.state.writes, 1);
});
test('expired clock and cancelled transaction do not accept an uploaded orphan', async () => {
  for (const expired of [true, false]) {
    const f = setup(); f.state.now = expired ? 2000 : 1000; f.state.rejectCommit = !expired;
    await assert.rejects(f.publisher.publish('root', f.expected.launchToken, f.input, f.output));
    assert.equal(f.objects.size, 1); assert.equal(f.accepted(), undefined);
  }
});
test('publication snapshots caller buffers and duplicate publication does not overwrite accepted state', async () => {
  const f = setup(), input = Buffer.from(f.input), output = Buffer.from(f.output);
  const pending = f.publisher.publish('root', f.expected.launchToken, input, output);
  input.fill(0); output.fill(0); await pending;
  const before = structuredClone(f.accepted());
  await assert.rejects(f.publisher.publish('root', f.expected.launchToken, f.input, f.output));
  assert.equal(f.objects.size, 1); assert.deepEqual(f.accepted(), before);
  f.accepted().verified.discreteLog = '204';
  await assert.rejects(f.publisher.reconcile('root', f.expected.launchToken, f.input), /metadata mismatch/);
});
