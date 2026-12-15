/** One approved controller ZIP publication for research fast-path plan A. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {ResearchFastPathMutationLog} from './support/research-fast-path-mutation-log.js';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const campaign = 'v2-adaptive-e2e-20261009125600';
const dir = join(root, 'artifacts/research-fast-path/20261009-simplified-path/step4-controller-publication-20261010');
const packageDir = join(root, 'artifacts/step14b/upstream-controller-package-758a5c3efa7440d9a3be3806b87b02bb');
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function cli(args: string[], credentials?: Record<string, string>) {
  return JSON.parse(execFileSync('aws', [...args, '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, AWS_MAX_ATTEMPTS: '1', ...(credentials ?? {})},
  }));
}
function main() {
  const planPath = join(root, 'artifacts/research-fast-path/20261009-simplified-path/step3-preparation-candidate-20261010.json');
  assert.equal(digest(readFileSync(planPath)), 'sha256:422a57ca21a6e5ca69aeaded13267185c6d792d9e14ec570df9771159ca0d0ce');
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  assert.equal(plan.technicalCampaign, campaign);
  assert.equal(plan.orderedPreparation[2].maximumWrites['s3:PutObject'], 3);
  const identity = cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Account, /^\d{12}$/);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const manifest = JSON.parse(readFileSync(join(packageDir, 'manifest.json'), 'utf8'));
  const item = manifest.builds[0];
  assert.equal(manifest.kind, 'controller');
  assert.equal(manifest.uploaded, false);
  assert.equal(manifest.repeatedBuildsMatch, true);
  assert.deepEqual(manifest.builds[1], {...item, zip: 'build-2/controller.zip'});
  const bytes = readFileSync(join(packageDir, item.zip));
  assert.equal(bytes.length, item.bytes);
  assert.equal(digest(bytes), 'sha256:' + item.sha256);
  assert.equal(manifest.key, `scientific-v2/controller/${item.sha256}.zip`);
  const bucket = `cdk-hnb659fds-assets-${identity.Account}-us-east-1`;
  const role = `arn:aws:iam::${identity.Account}:role/cdk-hnb659fds-file-publishing-role-${identity.Account}-us-east-1`;
  const trust = cli(['iam', 'get-role', '--role-name', role.split('/')[1], '--profile', 'adaptive-rho-deploy']).Role;
  assert.equal(trust.Arn, role);
  assert(trust.AssumeRolePolicyDocument.Statement.some((s: any) => s.Effect === 'Allow' &&
    s.Action === 'sts:AssumeRole' && s.Principal?.AWS === `arn:aws:iam::${identity.Account}:root` &&
    s.Condition?.Null?.['sts:ExternalId'] === 'true'));
  const inline = cli(['iam', 'get-role-policy', '--role-name', role.split('/')[1], '--policy-name',
    `cdk-hnb659fds-file-publishing-role-default-policy-${identity.Account}-us-east-1`,
    '--profile', 'adaptive-rho-deploy']).PolicyDocument;
  assert(inline.Statement.some((s: any) => s.Effect === 'Allow' &&
    s.Condition?.StringEquals?.['aws:ResourceAccount']?.includes(identity.Account) &&
    s.Resource?.includes(`arn:aws:s3:::${bucket}/*`) &&
    s.Action?.includes('s3:PutObject*') && s.Action?.includes('s3:GetObject*')));
  const assumed = cli(['sts', 'assume-role', '--role-arn', role,
    '--role-session-name', 'research-fast-path-controller', '--duration-seconds', '900',
    '--profile', 'adaptive-rho-deploy']).Credentials;
  const credentials = {AWS_ACCESS_KEY_ID: assumed.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: assumed.SecretAccessKey, AWS_SESSION_TOKEN: assumed.SessionToken};
  assert.equal(cli(['s3api', 'get-bucket-versioning', '--bucket', bucket,
    '--expected-bucket-owner', identity.Account], credentials).Status, 'Enabled');
  const stack = cli(['cloudformation', 'describe-stacks', '--stack-name',
    'AdaptiveRhoPlatform-dev-ExecutionPlane', '--profile', 'adaptive-rho-deploy']).Stacks[0];
  assert.equal(stack.StackStatus, 'UPDATE_COMPLETE');
  mkdirSync(dir, {recursive: true});
  const log = new ResearchFastPathMutationLog(join(dir, 'ledger'), campaign);
  const mutation = {operationId: 'controller-zip-publication', target: manifest.key,
    requestHash: digest(Buffer.from(JSON.stringify({bucket: '<ACCOUNT_ID>', key: manifest.key,
      sha256: item.sha256, ifNoneMatch: '*'})))};
  log.beginSession();
  try {
    assert.equal(log.status(mutation), 'absent', 'controller publication already attempted');
    assert(!existsSync(join(dir, 'controller-download.zip')), 'existing readback file');
    log.claim(mutation, Math.floor(Date.now() / 1000));
    let put: any;
    try {
      put = cli(['s3api', 'put-object', '--bucket', bucket, '--key', manifest.key,
        '--body', join(packageDir, item.zip), '--if-none-match', '*',
        '--expected-bucket-owner', identity.Account, '--content-type', 'application/zip',
        '--checksum-sha256', Buffer.from(item.sha256, 'hex').toString('base64')], credentials);
    } catch (error) {
      log.recordResponse(mutation, Math.floor(Date.now() / 1000), 'UNKNOWN');
      throw error;
    }
    assert(put.VersionId && put.VersionId !== 'null', 'missing S3 VersionId');
    log.recordResponse(mutation, Math.floor(Date.now() / 1000), put.RequestId ?? 'UNKNOWN');
    const readback = cli(['s3api', 'get-object', '--bucket', bucket, '--key', manifest.key,
      '--version-id', put.VersionId, '--expected-bucket-owner', identity.Account,
      join(dir, 'controller-download.zip')], credentials);
    assert.equal(readback.VersionId, put.VersionId);
    assert.equal(readback.ContentLength, item.bytes);
    assert.equal(digest(readFileSync(join(dir, 'controller-download.zip'))), 'sha256:' + item.sha256);
    log.reconcileReadback(mutation, Math.floor(Date.now() / 1000), 'sha256:' + item.sha256, true);
    console.log(JSON.stringify({status: 'PASS', key: manifest.key, versionId: put.VersionId,
      sha256: 'sha256:' + item.sha256, bytes: item.bytes}));
  } finally {log.endSession();}
}
try {main();} catch (error: any) {
  console.error(`controller publication stopped: ${error?.name ?? 'Error'}: ${error?.message ?? 'unknown error'}`);
  process.exitCode = 1;
}
