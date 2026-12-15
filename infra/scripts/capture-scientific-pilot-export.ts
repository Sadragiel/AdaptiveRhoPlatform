/** Materialize exact versions from an independently verified scientific pilot receipt. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseStageManifestV2 } from '../lib/scientific-stage-inputs-v2.js';
import { parseStageArtifactV2, scientificStagesV2, type StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';

const region = 'us-east-1';
const artifactRoot = resolve(__dirname, '../../artifacts');
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const limit = 512 * 1024 * 1024;

function beneath(root: string, path: string) {
  const part = relative(root, path);
  assert(part && !part.startsWith('..') && !isAbsolute(part), 'path must remain below artifacts');
}

async function save(path: string, body: Buffer) {
  await mkdir(dirname(path), { recursive: true });
  assert.equal(await realpath(dirname(path)),dirname(path),'capture artifact directory is aliased');
  let fd;
  try {
    fd = await open(path, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = await lstat(path);
    assert(existing.isFile() && !existing.isSymbolicLink() && existing.size === body.length,
      'existing captured artifact differs from the pinned receipt');
    assert((await readFile(path)).equals(body), 'existing captured artifact bytes changed');
    return;
  }
  try {
    await fd.writeFile(body);
    await fd.sync();
  } finally {
    await fd.close();
  }
}

async function main() {
  const [terminalPath, terminalHash, envelopePath, envelopeHash, destination] = process.argv.slice(2);
  assert(destination && digestPattern.test(terminalHash ?? '') && digestPattern.test(envelopeHash ?? ''));
  const home = await realpath(artifactRoot);
  const output = resolve(destination);
  beneath(home, output);
  beneath(home, resolve(output, 'files'));
  const parentOutput = await realpath(dirname(output));
  assert(parentOutput === home || relative(home, parentOutput) === relative(home, dirname(output)),
    'destination parent uses aliased path');
  const checkedJson = async (path: string, hash: string) => {
    const source = await realpath(path);
    beneath(home, source);
    const raw = await readFile(source);
    assert.equal(contentHash(raw), hash);
    return JSON.parse(raw.toString('utf8'));
  };
  const terminal = await checkedJson(terminalPath, terminalHash);
  const operator = await checkedJson(envelopePath, envelopeHash);
  const campaign = terminal.campaign;
  assert(typeof campaign === 'string' && /^v2-pilot-[A-Za-z0-9][A-Za-z0-9._-]{1,100}$/.test(campaign));
  assert(terminal.status === 'SUCCEEDED' && terminal.technicalResultsVerified && terminal.artifactIntegrityVerified && terminal.safeClosureVerified,
    'verified terminal scientific pilot required');
  const launch = operator.plan?.budget?.launch;
  const stages = operator.plan?.budget?.envelope?.stages;
  assert(launch?.campaignId === campaign && digestPattern.test(launch?.configurationHash) && stages);
  assert(terminal.artifacts?.length === scientificStagesV2.length);
  const refs = scientificStagesV2.map((stage, i) =>
    parseStageArtifactV2(terminal.artifacts[i], campaign, launch.configurationHash, stage));

  const approvedCli = (args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^AWS_/i.test(key)));
    Object.assign(env, {AWS_MAX_ATTEMPTS:'1',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',AWS_PAGER:''});
    try {
      return JSON.parse(execFileSync('aws', [...args, '--profile', 'adaptive-rho-deploy', '--region', region,
        '--output', 'json', '--no-cli-pager'], {encoding:'utf8', windowsHide:true, timeout:30000,
        stdio:['ignore','pipe','pipe'], env}));
    } catch {
      throw Error('scoped deployment CLI read failed');
    }
  };
  const identity = approvedCli(['sts','get-caller-identity']);
  const account = identity.Account ?? '';
  assert(/^[0-9]{12}$/.test(account) && /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//.test(identity.Arn ?? ''),
    'scoped deployment role required');
  const credential = approvedCli(['configure','export-credentials','--format','process']);
  assert(credential.AccessKeyId && credential.SecretAccessKey && credential.SessionToken, 'temporary role session required');
  const s3 = new S3Client({region, maxAttempts:1, endpoint:'https://s3.us-east-1.amazonaws.com',
    requestHandler:{connectionTimeout:3000,requestTimeout:15000}, credentials:{accessKeyId:credential.AccessKeyId,
      secretAccessKey:credential.SecretAccessKey,sessionToken:credential.SessionToken}});
  const files: { path: string; bytes: number; sha256: string; key: string; version_id: string }[] = [];
  const manifestRefs: StageArtifactV2[] = [];
  let transferred = 0;
  try {
    const bucket = ['adaptive-rho-dev-artifacts', account, region].join('-');
    await mkdir(output,{recursive:true});
    assert.equal(await realpath(output),output,'capture destination is an aliased path');
    const get = async (ref: { key: string; version_id: string; sha256: string }, cap: number) => {
      const res = await s3.send(new GetObjectCommand({
        Bucket: bucket, ExpectedBucketOwner: account, Key: ref.key, VersionId: ref.version_id, ChecksumMode:'ENABLED',
      }));
      assert.equal(res.VersionId, ref.version_id);
      assert.equal(res.ServerSideEncryption,'AES256');
      const count = res.ContentLength ?? -1;
      if (!res.Body || count < 0 || count > cap || transferred + count > limit) {
        res.Body?.transformToWebStream().cancel().catch(() => undefined);
        throw Error('S3 artifact exceeds capture bound');
      }
      const data = Buffer.from(await res.Body.transformToByteArray());
      assert(data.length === count && contentHash(data) === ref.sha256, 'captured bytes failed integrity validation');
      transferred += data.length;
      return data;
    };
    for (const ref of refs) {
      const raw = await get(ref, 262144);
      const manifest = parseStageManifestV2(raw, ref, stages[ref.stage]?.imageDigest, manifestRefs);
      await save(join(output, 'outer-manifests', ref.stage + '.json'), raw);
      for (const f of manifest.files) {
        const data = await get(f, f.bytes);
        assert.equal(data.length, f.bytes);
        const path = ref.stage + '/' + f.path;
        const target = resolve(output, 'files', path);
        beneath(resolve(output, 'files'), target);
        await save(target, data);
        files.push({ path, bytes: f.bytes, sha256: f.sha256, key: f.key, version_id: f.version_id });
      }
      manifestRefs.push(ref);
    }
    assert(files.some(f => f.path === 'execution/results/pilot-shard-0-results.json'));
    assert(files.some(f => f.path === 'execution/results/pilot-shard-1-results.json'));
    const index = Buffer.from(JSON.stringify({
      schema: 'pilot-dissertation-sources.1', kind: 'aws_scientific_pilot', campaign,
      configuration_hash: launch.configurationHash, terminal_sha256: terminalHash, operator_sha256: envelopeHash,
      outer_manifests: manifestRefs, files,
    }, null, 2) + '\n');
    await save(join(output, 'sources.json'), index);
    console.log(JSON.stringify({ campaign, files: files.length, bytes: transferred, index_sha256: contentHash(index), aws_writes: 0 }));
  } finally {
    s3.destroy();
  }
}
main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message.replace(/\b\d{12}\b/g, '<ACCOUNT_ID>') : 'capture failed';
  console.error(message);
  process.exitCode = 1;
});

