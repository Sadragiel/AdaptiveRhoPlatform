/** Preparation/review plus separately user-authorized exact execution2026-09-13.
 * Never replay publication/create/execute intent after uncertainty. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { scientificRuntimePreviewV2 } from '../lib/scientific-runtime-preview-v2.js';
import { scientificRuntimeImagesV2 } from '../lib/scientific-runtime-resources-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const root = resolve(__dirname, '../..'), dir = join(root, 'artifacts/step14b/scientific-runtime-20260913');
const stack = 'AdaptiveRhoPlatform-dev-ExecutionPlane', region = 'us-east-1';
const baseline = 'sha256:5f4f791fbed5212a32d82049f41a5cb8d2ce647d44491e7b6cdc212af4684dd7';
const hash = (x: unknown) => contentHash(Buffer.from(JSON.stringify(x)));
function save(name: string, value: unknown) {
  const fd = openSync(join(dir, name), 'wx');
  try { writeFileSync(fd, JSON.stringify(value, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
}
function cli(args: string[], env = process.env) {
  const s = execFileSync('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16e6, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '' } });
  return s.trim() ? JSON.parse(s) : {};
}
async function main() {
  const mode = process.argv[2]; assert.equal(process.argv.length, 3);
  assert.ok(['freeze', 'prepare', 'review', 'execute', 'status'].includes(mode));
  mkdirSync(dir, { recursive: true });
  if (mode === 'freeze') {
    const paths = ['generation/step06-smoke.json', 'spectral/step07-smoke.json', 'neural/step08-calibration.json',
      'selection/step09-smoke.json', 'local/step12-smoke.json'];
    const sources = paths.map(path => { const bytes = readFileSync(join(root, 'configs', path));
      return { path: 'configs/' + path, sha256: contentHash(bytes), configuration: JSON.parse(bytes.toString()) }; });
    const id = randomUUID().replaceAll('-', '');
    const configuration = { version: '14B.runtime-scope.1', purpose: 'technical-smoke-not-dissertation',
      sources, effectiveOverrides: { generation: { context_count: 10, r_values: [8], pool_size_per_context_per_r: 4 },
        training: { hidden_size: 8, epochs: 2, patience: 2, top_k: 1 },
        execution: { partition_count: 2, walk_count: 64, distinguished_bits: 3, max_segment_steps: 1024, policy: 'multi_criteria' } },
      runtimeImages: scientificRuntimeImagesV2, maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3,
      vcpu: 1, memoryGiB: 2, paidLaunchAuthorized: false,
      provenance: 'stage-store-c184c41e9feb4c42853993cf0eed19ec; actualStage/freshExecution evidence only' };
    const boundary = { campaign: 'v2-' + id, configurationHash: hash(configuration),
      codeRevision: '6d7b466af25e52d419254740b9fa75e9983b02d9',
      assemblyHash: '1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a' };
    save('scope.json', { boundary, configuration, name: 'step14b-runtime-' + id });
    console.log(JSON.stringify({ localOnly: true, boundary, paidLaunchAuthorized: false })); return;
  }
  const scope = JSON.parse(readFileSync(join(dir, 'scope.json'), 'utf8'));
  assert.equal(hash(scope.configuration), scope.boundary.configurationHash);
  assert.match(scope.name, /^step14b-runtime-[a-f0-9]{32}$/);
  assert.equal(scope.boundary.campaign, 'v2-' + scope.name.slice('step14b-runtime-'.length));
  assert.deepEqual(scope.configuration.runtimeImages, scientificRuntimeImagesV2);
  for (const s of scope.configuration.sources) assert.equal(contentHash(readFileSync(join(root, s.path))), s.sha256);
  const identity = cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account;
  const assume = (kind: string) => cli(['sts', 'assume-role', '--profile', 'adaptive-rho-deploy', '--role-arn',
    `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`, '--role-session-name', scope.name,
    '--duration-seconds', '900']).Credentials;
  const c = assume('deploy-role');
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_ACCESS_KEY_ID: c.AccessKeyId, AWS_SECRET_ACCESS_KEY: c.SecretAccessKey,
    AWS_SESSION_TOKEN: c.SessionToken }; delete env.AWS_PROFILE;
  const state = cli(['cloudformation', 'describe-stacks', '--stack-name', stack], env).Stacks[0];
  if (mode === 'status') {
    const intent = JSON.parse(readFileSync(join(dir, 'execute-intent.json'), 'utf8'));
    assert.equal(intent.name, 'step14b-runtime-2052a968de7945709eff79a559fd1fe0');
    const events = cli(['cloudformation', 'describe-stack-events', '--stack-name', stack], env).StackEvents
      .filter((e: any) => Date.parse(e.Timestamp) >= Date.parse(intent.at));
    const denied = events.filter((e: any) => /AccessDenied|not authorized|access denied/i.test(e.ResourceStatusReason ?? ''));
    if (denied.length) throw new Error(JSON.stringify(denied.map((e: any) => ({ id: e.LogicalResourceId, reason: e.ResourceStatusReason }))));
    const report: any = { at: new Date().toISOString(), status: state.StackStatus, events: events.slice(0, 10)
      .map((e: any) => ({ id: e.LogicalResourceId, status: e.ResourceStatus, reason: e.ResourceStatusReason })) };
    if (state.StackStatus === 'UPDATE_COMPLETE') {
      const response = cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original'], env);
      const template = typeof response.TemplateBody === 'string' ? JSON.parse(response.TemplateBody) : response.TemplateBody;
      assert.equal(hash(template), intent.templateHash);
      assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING', '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
      const completed = new Set(events.filter((e: any) => e.ResourceStatus === 'CREATE_COMPLETE').map((e: any) => e.LogicalResourceId));
      const review = JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8'));
      assert.ok(review.additions.every((x: any) => completed.has(x.id)), 'new resource completion evidence incomplete');
      Object.assign(report, { templateHash: hash(template), verifiedAdditions: 19, preserved: 43, activeTasks: 0 });
      if (!existsSync(join(dir, 'deployment-verification.json'))) save('deployment-verification.json', report);
    }
    console.log(JSON.stringify(report, null, 2)); return;
  }
  assert.equal(state.StackStatus, 'UPDATE_COMPLETE');
  assert.equal(state.RoleARN, `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const readTemplate = (extra: string[] = []) => { const r = cli(['cloudformation', 'get-template', '--stack-name', stack,
    '--template-stage', 'Original', ...extra], env); return typeof r.TemplateBody === 'string' ? JSON.parse(r.TemplateBody) : r.TemplateBody; };
  const live = readTemplate(); assert.equal(hash(live), baseline, 'live drift');
  const preview = scientificRuntimePreviewV2(JSON.stringify(live), account, scope.boundary);
  assert.equal(preview.preservedResources.length, 43); assert.equal(preview.additions.length, 19);
  assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
    '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
  if (mode === 'prepare') {
    assert.ok(!existsSync(join(dir, 'upload-intent.json')), 'publication attempted; use review/reconcile, never replay');
    const pub = assume('file-publishing-role');
    const s3 = new S3Client({ region, maxAttempts: 1, credentials: { accessKeyId: pub.AccessKeyId,
      secretAccessKey: pub.SecretAccessKey, sessionToken: pub.SessionToken } });
    const bytes = Buffer.from(JSON.stringify(preview.template)), key = contentHash(bytes).slice(7) + '.json';
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    save('upload-intent.json', { name: scope.name, baseline, templateHash: contentHash(bytes), key, at: new Date().toISOString() });
    const put = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: '*' }));
    assert.ok(put.VersionId && put.VersionId !== 'null');
    const read = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: put.VersionId }));
    assert.equal(contentHash(await read.Body!.transformToByteArray()), contentHash(bytes));
    save('upload.json', { key, version: put.VersionId, templateHash: contentHash(bytes) });
    save('create-intent.json', { name: scope.name, templateHash: contentHash(bytes), at: new Date().toISOString() });
    cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', scope.name,
      '--change-set-type', 'UPDATE', '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,
      '--role-arn', state.RoleARN, '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', scope.name,
      '--parameters', ...state.Parameters.map((p: any) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`)], env);
    console.log(JSON.stringify({ submitted: true, executed: false, name: scope.name })); return;
  }
  assert.ok(existsSync(join(dir, 'create-intent.json')));
  const result = cli(['cloudformation', 'describe-change-set', '--stack-name', stack, '--change-set-name', scope.name], env);
  if (result.Status === 'CREATE_PENDING' || result.Status === 'CREATE_IN_PROGRESS') {
    console.log(JSON.stringify({ pending: true, status: result.Status })); return;
  }
  assert.equal(result.Status, 'CREATE_COMPLETE', result.StatusReason);
  assert.equal(result.ExecutionStatus, 'AVAILABLE'); assert.ok(!result.NextToken);
  const changes = result.Changes.map((x: any) => x.ResourceChange);
  assert.deepEqual(changes.map((x: any) => x.LogicalResourceId).sort(), [...preview.additions].sort());
  for (const change of changes) { assert.equal(change.Action, 'Add');
    assert.equal(change.ResourceType, preview.template.Resources[change.LogicalResourceId].Type); }
  const candidate = readTemplate(['--change-set-name', scope.name]); assert.deepEqual(candidate, preview.template);
  assert.equal(hash(candidate), JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8')).templateHash);
  const report = { at: new Date().toISOString(), name: scope.name, status: result.Status,
    executionStatus: result.ExecutionStatus, additions: changes.map((x: any) => ({ id: x.LogicalResourceId, type: x.ResourceType })),
    preserved: 43, templateHash: hash(candidate), executed: false };
  if (!existsSync(join(dir, 'review.json'))) save('review.json', report);
  if (mode === 'execute') {
    assert.equal(scope.name, 'step14b-runtime-2052a968de7945709eff79a559fd1fe0');
    assert.equal(hash(candidate), 'sha256:b49cc0a63097f7fdcf5f6b244cd8b5d8593dd7c95f64cbdadc220b91de76d033');
    assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING', '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
    save('execute-intent.json', { name: scope.name, templateHash: hash(candidate), at: new Date().toISOString() });
    cli(['cloudformation', 'execute-change-set', '--stack-name', stack, '--change-set-name', scope.name,
      '--client-request-token', scope.name], env);
    console.log(JSON.stringify({ executionSubmitted: true, name: scope.name, tasksStarted: 0 })); return;
  }
  console.log(JSON.stringify(report, null, 2));
}
main().catch(e => { console.error(JSON.stringify({ failed: true,
  detail: String(e.stderr ?? e.message ?? '').replace(/\b[0-9]{12}\b/g, '<account>').slice(0, 1600),
  instruction: 'Stop AWS on AccessDenied; reconcile durable intent before any retry; never replay execution.' })); process.exitCode = 1; });
