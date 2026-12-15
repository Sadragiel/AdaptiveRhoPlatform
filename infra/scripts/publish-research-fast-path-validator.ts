/** One immutable ECR publication. An uncertain Docker push is never repeated. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, fsyncSync, openSync, readFileSync, writeSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const directory = join(root,
  'artifacts/step14b/adaptive-upstream-validator-f856bf137a4842c5b8584c20102fa2a0');
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
const built = JSON.parse(readFileSync(join(directory, 'image-local-verified.json'), 'utf8'));
assert.equal(manifest.campaign, 'v2-adaptive-e2e-20261009125600');
assert.equal(manifest.scopeHash,
  'sha256:5a8a3a01529718126b7dc3e13d7a9f046a24b304f7c0077baa4f41a64706e764');
assert.equal(built.scopeHash, manifest.scopeHash);
assert.equal(built.manifestDigest,
  'sha256:7cbab365a8e6f5d1eed07b82fbada4ad79fe21e4be3284916f3b317defd04265');
assert.equal(built.runtimeConfigEquivalent, true);
assert.equal(built.baseLayersPreserved, true);
assert.equal(built.localSmoke.imports, 'PASS');
function run(binary: string, args: string[], input?: string, timeout = 30000) {
  return execFileSync(binary, args, {encoding: 'utf8', input, timeout, windowsHide: true,
    maxBuffer: 8e6, stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, AWS_MAX_ATTEMPTS: '1'}});
}
function aws(args: string[]) {
  return JSON.parse(run('aws', [...args, '--profile', 'adaptive-rho-deploy',
    '--region', 'us-east-1', '--output', 'json', '--no-cli-pager']));
}
function save(name: string, value: unknown, account: string) {
  const raw = JSON.stringify(value, null, 2).replaceAll(account, '<ACCOUNT_ID>') + '\n';
  const fd = openSync(join(directory, name), 'wx', 0o600);
  try {writeSync(fd, raw); fsyncSync(fd);} finally {closeSync(fd);}
}
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const identity = aws(['sts', 'get-caller-identity']);
assert.match(identity.Account, /^\d{12}$/);
assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const account = identity.Account;
const repository = aws(['ecr', 'describe-repositories', '--repository-names',
  'adaptive-rho-dev-workers']).repositories;
assert.equal(repository.length, 1);
assert.equal(repository[0].imageTagMutability, 'IMMUTABLE');
assert.equal(repository[0].imageTagMutabilityExclusionFilters?.length ?? 0, 0);
assert.equal(manifest.imageTag, 'research-fast-path-validator-f856bf137a4842c5b8584c20102fa2a0');
const imageIds = aws(['ecr', 'list-images', '--repository-name',
  'adaptive-rho-dev-workers']).imageIds;
assert(!imageIds.some((image: any) => image.imageTag === manifest.imageTag),
  'immutable tag already exists; no push');
const local = JSON.parse(run('docker', ['image', 'inspect', built.manifestDigest]))[0];
assert.equal(local.Id, built.manifestDigest);
assert.equal(local.Os, 'linux');
assert.equal(local.Architecture, 'amd64');
assert.equal(local.Config.User, '65532:65532');
const dockerConfig = JSON.parse(readFileSync(join(homedir(), '.docker/config.json'), 'utf8'));
assert.equal(dockerConfig.credsStore, 'desktop');
const registry = `${account}.dkr.ecr.us-east-1.amazonaws.com`;
const target = `${registry}/adaptive-rho-dev-workers:${manifest.imageTag}`;
let password = run('aws', ['ecr', 'get-login-password', '--profile',
  'adaptive-rho-deploy', '--region', 'us-east-1']);
try {run('docker', ['login', '--username', 'AWS', '--password-stdin', registry], password);}
finally {password = '';}
run('docker', ['tag', built.manifestDigest, target]);
save('step4-publication-intent.json', {schemaVersion: 'research-fast-path.ecr-intent.1',
  imageTag: manifest.imageTag, manifestDigest: built.manifestDigest,
  configDigest: built.configDigest, at: new Date().toISOString()}, account);
console.log('Pushing one immutable validator image. No automatic retry.');
run('docker', ['push', target], undefined, 180000);
save('step4-publication-ack.json', {schemaVersion: 'research-fast-path.ecr-ack.1',
  imageTag: manifest.imageTag, manifestDigest: built.manifestDigest,
  at: new Date().toISOString()}, account);
const details = aws(['ecr', 'describe-images', '--repository-name',
  'adaptive-rho-dev-workers', '--image-ids', `imageTag=${manifest.imageTag}`]).imageDetails;
assert.equal(details.length, 1);
assert.equal(details[0].imageDigest, built.manifestDigest);
const response = aws(['ecr', 'batch-get-image', '--repository-name',
  'adaptive-rho-dev-workers', '--image-ids', `imageDigest=${built.manifestDigest}`]);
assert.equal(response.failures.length, 0);
assert.equal(response.images.length, 1);
const manifestBytes = Buffer.from(response.images[0].imageManifest);
assert.equal(digest(manifestBytes), built.manifestDigest);
assert.equal(JSON.parse(manifestBytes.toString()).config.digest, built.configDigest);
save('step4-publication-readback.json', {schemaVersion: 'research-fast-path.ecr-readback.1',
  imageTag: manifest.imageTag, manifestDigest: built.manifestDigest,
  configDigest: built.configDigest, exact: true, at: new Date().toISOString()}, account);
console.log(JSON.stringify({status: 'PASS', imageTag: manifest.imageTag,
  manifestDigest: built.manifestDigest, configDigest: built.configDigest}));
