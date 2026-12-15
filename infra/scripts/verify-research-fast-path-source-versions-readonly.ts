/** One-shot, read-only verification of the seven exact historical settings versions. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const manifestPath = join(root, 'artifacts/research-fast-path/20261009-simplified-path',
  'step3-iam-before-after-978cb55e-a18f-42a6-be40-b22e48560469',
  'settings-publications.redacted.json');
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const manifestBytes = readFileSync(manifestPath);
assert.equal(digest(manifestBytes),
  'sha256:fd130ddeff213b8a18df41a4fcbcbcdc7e9ffb96e1773c50052e8842c3389e7f');
const rows = JSON.parse(manifestBytes.toString()) as Array<Record<string, unknown>>;
assert.deepEqual(rows.map(row => row.file),
  ['generation.json', 'evaluation.json', 'training.json', 'selection.json',
    'execution-0.json', 'execution-1.json', 'reduction.json']);
const cli = (args: string[]) => JSON.parse(execFileSync('aws', [...args, '--profile',
  'adaptive-rho-deploy', '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'],
{ encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
const identity = cli(['sts', 'get-caller-identity']);
assert.match(identity.Account, /^\d{12}$/);
assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const creds = JSON.parse(execFileSync('aws', ['configure', 'export-credentials', '--profile',
  'adaptive-rho-deploy', '--format', 'process'],
{ encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
assert(creds.AccessKeyId && creds.SecretAccessKey && creds.SessionToken);
const client = new S3Client({ region: 'us-east-1', maxAttempts: 1,
  requestHandler: { connectionTimeout: 3000, requestTimeout: 15000 },
  credentials: { accessKeyId: creds.AccessKeyId, secretAccessKey: creds.SecretAccessKey,
    sessionToken: creds.SessionToken } });
const sourceRoot = join(root, 'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/settings');
async function main() {
try {
  for (const row of rows) {
    const file = String(row.file);
    const local = readFileSync(join(sourceRoot, file));
    assert.equal(digest(local), row.sourceSha256, `${file} local source hash`);
    assert.equal(local.length, row.sourceBytes, `${file} local source length`);
    const bucket = String(row.sourceBucket).replace('<ACCOUNT_ID>', identity.Account);
    assert.equal(bucket, `adaptive-rho-dev-artifacts-${identity.Account}-us-east-1`);
    const key = String(row.sourceKey);
    assert.match(key, new RegExp(`^jobs/v2/(generation|evaluation|training|selection|execution|reduction)/v2-adaptive-acceptance-20260917/`));
    assert.equal(key.split('/').at(-1), String(row.sourceSha256).slice(7));
    const versionId = String(row.sourceVersionId);
    assert(versionId.length > 0 && versionId !== 'null');
    const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }));
    assert.equal(got.VersionId, versionId, `${file} VersionId`);
    assert(got.Body, `${file} missing body`);
    const body = await got.Body.transformToByteArray();
    assert.equal(body.length, local.length, `${file} live byte length`);
    assert.equal(got.ContentLength, local.length, `${file} S3 ContentLength`);
    assert.equal(digest(body), row.sourceSha256, `${file} live hash`);
    assert.deepEqual(Buffer.from(body), local, `${file} byte equality`);
    console.log(`${file} PASS ${digest(body)} bytes=${body.length}`);
  }
} finally {
  client.destroy();
}
}
main().catch(error => {
  console.error(`read-only source verification stopped: ${error?.name ?? 'Error'}: ${error?.message ?? 'unknown error'}`);
  process.exitCode = 1;
});
