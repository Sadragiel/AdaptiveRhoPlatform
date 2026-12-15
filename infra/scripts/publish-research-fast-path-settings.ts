/** One approved, conditional publication of seven technical-campaign settings. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {GetObjectCommand, PutObjectCommand, S3Client} from '@aws-sdk/client-s3';
import {ResearchFastPathMutationLog} from './support/research-fast-path-mutation-log.js';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const campaign = 'v2-adaptive-e2e-20261009125600';
const parent = join(root, 'artifacts/research-fast-path/20261009-simplified-path');
const mappingPath = join(parent,
  'step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f',
  'settings-publications.redacted.json');
const receiptDirectory = join(parent, 'step4-settings-publication-20261010');
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const mappingBytes = readFileSync(mappingPath);
assert.equal(digest(mappingBytes),
  'sha256:fd130ddeff213b8a18df41a4fcbcbcdc7e9ffb96e1773c50052e8842c3389e7f');
type Row = {stage: string; file: string; sourceBucket: string; sourceKey: string;
  sourceVersionId: string; sourceSha256: string; sourceBytes: number;
  targetBucket: string; targetKey: string; targetSha256: string;
  targetBytes: number; targetBodyBase64: string};
const rows = JSON.parse(mappingBytes.toString('utf8')) as Row[];
assert.deepEqual(rows.map(row => row.file),
  ['generation.json', 'evaluation.json', 'training.json', 'selection.json',
    'execution-0.json', 'execution-1.json', 'reduction.json']);

function cli(args: string[]) {
  return JSON.parse(execFileSync('aws', [...args, '--profile', 'adaptive-rho-deploy',
    '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'],
  {encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, AWS_MAX_ATTEMPTS: '1'}}));
}
function writeOnce(path: string, value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  const fd = openSync(path, 'wx', 0o600);
  try {writeSync(fd, bytes); fsyncSync(fd);} finally {closeSync(fd);}
}
async function exactVersion(client: S3Client, bucket: string, key: string,
  versionId: string, expected: Uint8Array, expectedHash: string) {
  const got = await client.send(new GetObjectCommand({Bucket: bucket, Key: key, VersionId: versionId}));
  assert.equal(got.VersionId, versionId, 'S3 VersionId mismatch');
  assert(got.Body, 'S3 body missing');
  const body = await got.Body.transformToByteArray();
  assert.equal(body.length, expected.length, 'S3 body length mismatch');
  assert.equal(got.ContentLength, expected.length, 'S3 ContentLength mismatch');
  assert.equal(digest(body), expectedHash, 'S3 body hash mismatch');
  assert.deepEqual(Buffer.from(body), Buffer.from(expected), 'S3 byte mismatch');
}

async function main() {
  const identity = cli(['sts', 'get-caller-identity']);
  assert.match(identity.Account, /^\d{12}$/);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const creds = JSON.parse(execFileSync('aws', ['configure', 'export-credentials', '--profile',
    'adaptive-rho-deploy', '--format', 'process'],
  {encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}));
  assert(creds.AccessKeyId && creds.SecretAccessKey && creds.SessionToken);
  const client = new S3Client({region: 'us-east-1', maxAttempts: 1,
    requestHandler: {connectionTimeout: 3000, requestTimeout: 15000},
    credentials: {accessKeyId: creds.AccessKeyId, secretAccessKey: creds.SecretAccessKey,
      sessionToken: creds.SessionToken}});
  const log = new ResearchFastPathMutationLog(receiptDirectory, campaign);
  log.beginSession();
  try {
    for (const row of rows) {
      const expectedBucket = `adaptive-rho-dev-artifacts-${identity.Account}-us-east-1`;
      const sourceBucket = row.sourceBucket.replace('<ACCOUNT_ID>', identity.Account);
      const targetBucket = row.targetBucket.replace('<ACCOUNT_ID>', identity.Account);
      assert.equal(sourceBucket, expectedBucket);
      assert.equal(targetBucket, expectedBucket);
      assert(row.sourceKey.includes('/v2-adaptive-acceptance-20260917/'));
      assert(row.targetKey.includes(`/${campaign}/`));
      assert.equal(row.sourceKey.split('/').at(-1), row.sourceSha256.slice(7));
      assert.equal(row.targetKey.split('/').at(-1), row.targetSha256.slice(7));
      const localSource = readFileSync(join(root,
        'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/settings',
        row.file));
      assert.equal(localSource.length, row.sourceBytes);
      assert.equal(digest(localSource), row.sourceSha256);
      const target = Buffer.from(row.targetBodyBase64, 'base64');
      assert.equal(target.length, row.targetBytes);
      assert.equal(digest(target), row.targetSha256);
      const operationId = 'settings-' + row.file.replace(/\.json$/, '').replace(/[^a-z0-9-]/g, '-');
      const mutation = {operationId, target: row.targetKey,
        requestHash: digest(Buffer.from(JSON.stringify({key: row.targetKey,
          versioned: true, ifNoneMatch: '*', bodyHash: row.targetSha256}) + '\n'))};
      assert.equal(log.status(mutation), 'absent', 'settings mutation already attempted');
      await exactVersion(client, sourceBucket, row.sourceKey, row.sourceVersionId,
        localSource, row.sourceSha256);
      log.claim(mutation, Math.floor(Date.now() / 1000));
      let put;
      try {
        put = await client.send(new PutObjectCommand({Bucket: targetBucket,
          Key: row.targetKey, Body: target, IfNoneMatch: '*'}));
      } catch (error) {
        log.recordResponse(mutation, Math.floor(Date.now() / 1000), 'UNKNOWN');
        throw error;
      }
      assert(put.VersionId && put.VersionId !== 'null', 'versioned PutObject did not return VersionId');
      writeOnce(join(receiptDirectory, `${operationId}.s3-ack.json`),
        {schema: 'research-fast-path-settings-ack.1', campaign, file: row.file,
          targetKey: row.targetKey, targetSha256: row.targetSha256,
          versionId: put.VersionId, requestId: put.$metadata.requestId ?? 'UNKNOWN'});
      log.recordResponse(mutation, Math.floor(Date.now() / 1000),
        put.$metadata.requestId ?? 'UNKNOWN');
      await exactVersion(client, targetBucket, row.targetKey, put.VersionId,
        target, row.targetSha256);
      log.reconcileReadback(mutation, Math.floor(Date.now() / 1000), row.targetSha256, true);
      console.log(`${row.file} PASS target=${row.targetSha256} VersionId=${put.VersionId}`);
    }
  } finally {
    client.destroy();
    log.endSession();
  }
}
main().catch(error => {
  console.error(`settings publication stopped: ${error?.name ?? 'Error'}: ${error?.message ?? 'unknown error'}`);
  process.exitCode = 1;
});
