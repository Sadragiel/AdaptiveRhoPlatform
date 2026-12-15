import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { SFNClient } from '@aws-sdk/client-sfn';
import { contentHash, parseWorkMessage, workKey, WorkIdentity } from '../lib/cloud-worker-contract.js';
import { ArtifactTransport, QueueTransport, CallbackTransport } from '../lib/cloud-worker-transports.js';
const identity: WorkIdentity = { experimentId: 'test-14a', taskClass: 'execution', configurationHash: `sha256:${'a'.repeat(64)}` };
const token = 'synthetic-callback-token';
const body = (change = {}) => JSON.stringify({ schema_version: '1.0.0', task_class: identity.taskClass,
  task_token: token, experiment_id: identity.experimentId, input: { experiment_id: identity.experimentId,
    configuration_hash: identity.configurationHash, untrusted_command: 'must never propagate' }, ...change });
const queueUrl = 'https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-execution';
test('queue payload is scoped and excludes token/arbitrary input from JSON logs', () => {
  const message = parseWorkMessage(body(), 'execution');
  assert.equal(message.taskToken, token);
  assert.doesNotMatch(JSON.stringify(message), /synthetic|untrusted_command/);
  for (const change of [{ schema_version: '2.0.0' }, { experiment_id: '../escape' },
    { task_class: 'generation' }, { extra: true }, { input: { experiment_id: 'other' } }])
    assert.throws(() => parseWorkMessage(body(change), 'execution'));
});
test('artifact write is hash-addressed, conditional and encrypted; reference pins version', async () => {
  let input: any;
  const client = { async send(c: any) { input = c.input; return { VersionId: 'version-1' }; } } as unknown as S3Client;
  const bytes = Buffer.from('scientific result'), ref = await new ArtifactTransport(client, 'test-bucket').put(identity, bytes);
  assert.equal(input.IfNoneMatch, '*'); assert.equal(input.ServerSideEncryption, 'AES256');
  assert.equal(ref.key, `${workKey(identity)}/objects/${contentHash(bytes).slice(7)}`);
  assert.equal(ref.versionId, 'version-1');
});
test('artifact read rejects corruption, oversized streams and cross-experiment references', async () => {
  const bytes = Buffer.from('valid'), ref = { key: `${workKey(identity)}/objects/${contentHash(bytes).slice(7)}`,
    versionId: 'v1', sha256: contentHash(bytes), bytes: bytes.length };
  const client = { async send() { return { VersionId: 'v1', Body: Readable.from([Buffer.from('wrong')]) }; } } as unknown as S3Client;
  await assert.rejects(new ArtifactTransport(client, 'test-bucket').get(identity, ref), /invalid artifact reference|integrity/);
  await assert.rejects(new ArtifactTransport(client, 'test-bucket', 4).get(identity, ref));
  await assert.rejects(new ArtifactTransport(client, 'test-bucket').get({ ...identity, experimentId: 'other' }, ref));
});
test('duplicate immutable put verifies existing bytes and never overwrites', async () => {
  const bytes = Buffer.from('same'); const calls: string[] = [];
  const client = { async send(c: any) { calls.push(c.constructor.name);
    if (c.constructor.name === 'PutObjectCommand') throw Object.assign(new Error('exists'), { name: 'PreconditionFailed' });
    return { VersionId: 'existing-version', Body: Readable.from([bytes]) };
  } } as unknown as S3Client;
  assert.equal((await new ArtifactTransport(client, 'test-bucket').put(identity, bytes)).versionId, 'existing-version');
  assert.deepEqual(calls, ['PutObjectCommand', 'GetObjectCommand']);
});
test('SQS uses bounded long poll, heartbeat, explicit ack and redacted receipt', async () => {
  const calls: any[] = [];
  const client = { async send(c: any) { calls.push(c); return c.constructor.name === 'ReceiveMessageCommand'
    ? { Messages: [{ Body: body(), ReceiptHandle: 'synthetic-receipt' }] } : {}; } } as unknown as SQSClient;
  const queue = new QueueTransport(client, queueUrl, 'execution');
  const delivery = (await queue.receive())!;
  assert.doesNotMatch(JSON.stringify(delivery), /synthetic/);
  assert.equal(calls.length, 1); assert.equal(calls[0].input.MaxNumberOfMessages, 1);
  await queue.heartbeat(delivery); await queue.acknowledge(delivery);
  assert.deepEqual(calls.map(c => c.constructor.name), ['ReceiveMessageCommand', 'ChangeMessageVisibilityCommand', 'DeleteMessageCommand']);
  assert.throws(() => new QueueTransport(client, queueUrl.replace('us-east-1', 'eu-central-1'), 'execution'));
});
test('malformed messages and SDK failures never acknowledge queue delivery', async () => {
  let count = 0;
  const client = { async send() { count++; return { Messages: [{ Body: '{}', ReceiptHandle: 'receipt' }] }; } } as unknown as SQSClient;
  await assert.rejects(new QueueTransport(client, queueUrl, 'execution').receive()); assert.equal(count, 1);
});
test('callback retains next-stage identity but never includes token in output', async () => {
  const calls: any[] = [];
  const client = { async send(c: any) { calls.push(c.input); return {}; } } as unknown as SFNClient;
  const callback = new CallbackTransport(client), message = parseWorkMessage(body(), 'execution');
  const hash = contentHash(Buffer.from('result'));
  await callback.complete(message, { key: `${workKey(identity)}/objects/${hash.slice(7)}`, versionId: 'v1', sha256: hash, bytes: 6 });
  assert.equal(JSON.parse(calls[0].output).configuration_hash, identity.configurationHash);
  assert.doesNotMatch(calls[0].output, /synthetic/);
  await callback.fail(message); assert.equal(calls[1].error, 'WorkerFailed');
});
