/** Publish the exact approved technical launch plan once, after seven settings receipts. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {GetObjectCommand, PutObjectCommand, S3Client} from '@aws-sdk/client-s3';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {ResearchFastPathMutationLog} from './support/research-fast-path-mutation-log.js';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const campaign = 'v2-adaptive-e2e-20261009125600';
const directory = join(root, 'artifacts/research-fast-path/20261009-simplified-path/step4-launch-plan-20261010');
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function cli(args: string[]) {
  return JSON.parse(execFileSync('aws', [...args, '--profile', 'adaptive-rho-deploy',
    '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'],
  {encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, AWS_MAX_ATTEMPTS: '1'}}));
}
function writeOnce(path: string, value: unknown) {
  const fd = openSync(path, 'wx', 0o600);
  try {writeSync(fd, JSON.stringify(value) + '\n'); fsyncSync(fd);} finally {closeSync(fd);}
}
async function main() {
  const identity = cli(['sts', 'get-caller-identity']);
  assert.match(identity.Account, /^\d{12}$/);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const evidence = JSON.parse(readFileSync(join(directory, 'preparation.json'), 'utf8'));
  assert.equal(evidence.schemaVersion, 'research-fast-path.step4-launch-plan-preparation.1');
  assert.equal(evidence.campaign, campaign);
  assert.equal(evidence.settings.length, 7);
  assert.equal(evidence.published, false);
  const redacted = readFileSync(join(directory, 'launch-plan.redacted.json'), 'utf8');
  assert(!redacted.includes(identity.Account));
  const bytes = Buffer.from(redacted.replaceAll('<ACCOUNT_ID>', identity.Account));
  assert.equal(bytes.length, evidence.bytes);
  assert.equal(digest(bytes), evidence.sha256);
  const plan = parseLaunchPlanV2(bytes);
  assert.equal(plan.account, identity.Account);
  assert.equal(plan.campaignId, campaign);
  assert.equal(evidence.key, `scientific-v2/launch-plans/${campaign}/${evidence.sha256.slice(7)}.json`);
  const refs = Object.values(plan.stages).flatMap(stage => stage.settings);
  assert.equal(refs.length, 7);
  for (const reference of refs) assert(evidence.settings.some((item: any) =>
    item.key === reference.key && item.version_id === reference.version_id &&
    item.sha256 === reference.sha256 && item.bytes === reference.bytes));
  const credentials = JSON.parse(execFileSync('aws', ['configure', 'export-credentials',
    '--profile', 'adaptive-rho-deploy', '--format', 'process'],
  {encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}));
  assert(credentials.AccessKeyId && credentials.SecretAccessKey && credentials.SessionToken);
  const client = new S3Client({region: 'us-east-1', maxAttempts: 1,
    requestHandler: {connectionTimeout: 3000, requestTimeout: 15000},
    credentials: {accessKeyId: credentials.AccessKeyId,
      secretAccessKey: credentials.SecretAccessKey, sessionToken: credentials.SessionToken}});
  const ledgerDirectory = join(directory, 'ledger');
  mkdirSync(ledgerDirectory, {recursive: true});
  const log = new ResearchFastPathMutationLog(ledgerDirectory, campaign);
  log.beginSession();
  const mutation = {operationId: 'launch-plan-publication', target: evidence.key,
    requestHash: digest(Buffer.from(JSON.stringify({key: evidence.key,
      bodyHash: evidence.sha256, ifNoneMatch: '*', versioned: true}) + '\n'))};
  try {
    assert.equal(log.status(mutation), 'absent', 'launch plan publication already attempted');
    log.claim(mutation, Math.floor(Date.now() / 1000));
    const bucket = `adaptive-rho-dev-artifacts-${identity.Account}-us-east-1`;
    let put;
    try {
      put = await client.send(new PutObjectCommand({Bucket: bucket,
        Key: evidence.key, Body: bytes, IfNoneMatch: '*'}));
    } catch (error) {
      log.recordResponse(mutation, Math.floor(Date.now() / 1000), 'UNKNOWN');
      throw error;
    }
    assert(put.VersionId && put.VersionId !== 'null', 'missing S3 VersionId');
    writeOnce(join(directory, 'publication-ack.json'),
      {schemaVersion: 'research-fast-path.launch-plan-ack.1', key: evidence.key,
        sha256: evidence.sha256, bytes: bytes.length, versionId: put.VersionId,
        requestId: put.$metadata.requestId ?? 'UNKNOWN'});
    log.recordResponse(mutation, Math.floor(Date.now() / 1000),
      put.$metadata.requestId ?? 'UNKNOWN');
    const got = await client.send(new GetObjectCommand({Bucket: bucket,
      Key: evidence.key, VersionId: put.VersionId}));
    assert.equal(got.VersionId, put.VersionId);
    assert(got.Body);
    const actual = await got.Body.transformToByteArray();
    assert.equal(actual.length, bytes.length);
    assert.equal(got.ContentLength, bytes.length);
    assert.equal(digest(actual), evidence.sha256);
    assert.deepEqual(Buffer.from(actual), bytes);
    log.reconcileReadback(mutation, Math.floor(Date.now() / 1000), evidence.sha256, true);
    console.log(JSON.stringify({status: 'PASS', key: evidence.key,
      sha256: evidence.sha256, bytes: bytes.length, versionId: put.VersionId}));
  } finally {
    client.destroy();
    log.endSession();
  }
}
main().catch(error => {
  console.error(`launch-plan publication stopped: ${error?.name ?? 'Error'}: ${error?.message ?? 'unknown error'}`);
  process.exitCode = 1;
});
