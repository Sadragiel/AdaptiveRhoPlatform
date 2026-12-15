/** Prepare/review plus separately authorized exact execution on2026-09-14. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificPythonImageUpdateV2, correctedScientificPythonImageV2 } from '../lib/scientific-python-image-update-v2.js';
const region = 'us-east-1', stack = 'AdaptiveRhoPlatform-dev-ExecutionPlane';
const dir = resolve(__dirname, '../../artifacts/step14b/python-image-update-20260914');
const baseline = 'sha256:b49cc0a63097f7fdcf5f6b244cd8b5d8593dd7c95f64cbdadc220b91de76d033';
const approvedName = 'step14b-pythonimage-b7d7765a573f4df9a4d64f081676368f';
const approvedHash = 'sha256:fe3663e8a40bec4f6420d6b7c9c7c2bd0e93700291bad6f425f1a391f88c489d';
const hash = (v: unknown) => contentHash(Buffer.from(JSON.stringify(v)));
function save(name: string, value: unknown) {
  const fd = openSync(join(dir, name), 'wx');
  try { writeFileSync(fd, JSON.stringify(value, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
}
function cli(args: string[], env = process.env) {
  const raw = execFileSync('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16e6,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '' } });
  return raw.trim() ? JSON.parse(raw) : {};
}
async function main() {
  const mode = process.argv[2]; assert.equal(process.argv.length, 3);
  assert.ok(['prepare', 'review', 'execute', 'status'].includes(mode));
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, 'scope.json'))) {
    assert.equal(mode, 'prepare');
    save('scope.json', { name: 'step14b-pythonimage-' + randomUUID().replaceAll('-', ''), baseline,
      image: correctedScientificPythonImageV2, executeAuthorized: false });
  }
  const scope = JSON.parse(readFileSync(join(dir, 'scope.json'), 'utf8'));
  assert.match(scope.name, /^step14b-pythonimage-[a-f0-9]{32}$/);
  assert.equal(scope.baseline, baseline); assert.equal(scope.image, correctedScientificPythonImageV2);
  assert.equal(scope.executeAuthorized, false);
  if (mode === 'prepare') assert.ok(!existsSync(join(dir, 'upload-intent.json')), 'previous intent: reconcile, never replay');
  const identity = cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account; assert.match(account, /^[0-9]{12}$/);
  const assume = (kind: string) => cli(['sts', 'assume-role', '--profile', 'adaptive-rho-deploy',
    '--role-arn', `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,
    '--role-session-name', scope.name, '--duration-seconds', '900']).Credentials;
  const credentials = assume('deploy-role');
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_ACCESS_KEY_ID: credentials.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: credentials.SecretAccessKey, AWS_SESSION_TOKEN: credentials.SessionToken };
  delete env.AWS_PROFILE;
  const state = cli(['cloudformation', 'describe-stacks', '--stack-name', stack], env).Stacks[0];
  assert.equal(state.RoleARN, `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const template = (extra: string[] = []) => {
    const r = cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original', ...extra], env);
    return typeof r.TemplateBody === 'string' ? JSON.parse(r.TemplateBody) : r.TemplateBody;
  };
  if (mode === 'status') {
    const intent = JSON.parse(readFileSync(join(dir, 'execute-intent.json'), 'utf8'));
    assert.equal(scope.name, approvedName); assert.equal(intent.name, approvedName);
    assert.equal(intent.templateHash, approvedHash);
    const events = cli(['cloudformation', 'describe-stack-events', '--stack-name', stack], env).StackEvents
      .filter((e: any) => Date.parse(e.Timestamp) >= Date.parse(intent.at));
    const denied = events.filter((e: any) => /AccessDenied|not authorized|access denied/i.test(e.ResourceStatusReason ?? ''));
    if (denied.length) throw new Error(JSON.stringify(denied.map((e: any) => ({ id: e.LogicalResourceId, reason: e.ResourceStatusReason }))));
    const report: any = { name: approvedName, at: new Date().toISOString(), status: state.StackStatus,
      events: events.slice(0, 12).map((e: any) => ({ id: e.LogicalResourceId, status: e.ResourceStatus, reason: e.ResourceStatusReason })) };
    if (state.StackStatus === 'UPDATE_COMPLETE') {
      assert.equal(hash(template()), approvedHash);
      const review = JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8'));
      const completed = new Set(events.filter((e: any) => e.ResourceStatus === 'UPDATE_COMPLETE').map((e: any) => e.LogicalResourceId));
      assert.ok(review.changes.every((c: any) => completed.has(c.id)), 'five update completion events required');
      assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
        '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
      Object.assign(report, { templateHash: approvedHash, updatedTaskDefinitions: 5, preservedResources: 57, activeTasks: 0 });
      if (!existsSync(join(dir, 'deployment-verification.json'))) save('deployment-verification.json', report);
    }
    console.log(JSON.stringify(report, null, 2)); return;
  }
  assert.equal(state.StackStatus, 'UPDATE_COMPLETE');
  const live = template(); assert.equal(hash(live), baseline, 'deployed template drift');
  const preview = scientificPythonImageUpdateV2(live, account);
  assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
    '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
  const remote = cli(['ecr', 'describe-images', '--repository-name', 'adaptive-rho-dev-workers', '--image-ids',
    `imageDigest=${correctedScientificPythonImageV2}`, '--profile', 'adaptive-rho-deploy']);
  assert.equal(remote.imageDetails.length, 1); assert.equal(remote.imageDetails[0].imageDigest, correctedScientificPythonImageV2);
  if (mode === 'prepare') {
    const pub = assume('file-publishing-role');
    const s3 = new S3Client({ region, maxAttempts: 1, credentials: { accessKeyId: pub.AccessKeyId,
      secretAccessKey: pub.SecretAccessKey, sessionToken: pub.SessionToken } });
    const bytes = Buffer.from(JSON.stringify(preview.template)), digest = contentHash(bytes), key = digest.slice(7) + '.json';
    assert.ok(bytes.length < 1_000_000);
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    save('upload-intent.json', { name: scope.name, baseline, templateHash: digest, key, at: new Date().toISOString() });
    const put = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: '*' }));
    assert.ok(put.VersionId && put.VersionId !== 'null');
    const get = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: put.VersionId }));
    assert.equal(get.ContentLength, bytes.length);
    assert.equal(contentHash(await get.Body!.transformToByteArray()), digest);
    save('upload.json', { key, version: put.VersionId, templateHash: digest });
    save('create-intent.json', { name: scope.name, templateHash: digest, at: new Date().toISOString() });
    cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', scope.name,
      '--change-set-type', 'UPDATE', '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,
      '--role-arn', state.RoleARN, '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', scope.name,
      '--parameters', ...state.Parameters.map((p: any) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`)], env);
    console.log(JSON.stringify({ submitted: true, executed: false, name: scope.name })); return;
  }
  assert.ok(existsSync(join(dir, 'create-intent.json')));
  const result = cli(['cloudformation', 'describe-change-set', '--stack-name', stack, '--change-set-name', scope.name], env);
  if (['CREATE_PENDING', 'CREATE_IN_PROGRESS'].includes(result.Status)) {
    console.log(JSON.stringify({ pending: true, status: result.Status })); return;
  }
  assert.equal(result.Status, 'CREATE_COMPLETE', result.StatusReason); assert.equal(result.ExecutionStatus, 'AVAILABLE');
  assert.ok(!result.NextToken);
  const changes = result.Changes.map((v: any) => v.ResourceChange);
  assert.deepEqual(changes.map((c: any) => c.LogicalResourceId).sort(), [...preview.changedLogicalIds].sort());
  for (const c of changes) {
    assert.equal(c.Action, 'Modify'); assert.equal(c.ResourceType, 'AWS::ECS::TaskDefinition');
    assert.deepEqual(c.Scope, ['Properties']);
    assert.ok(c.Details.every((d: any) => d.Target.Attribute === 'Properties' && d.Target.Name === 'ContainerDefinitions'));
  }
  const candidate = template(['--change-set-name', scope.name]); assert.deepEqual(candidate, preview.template);
  assert.equal(hash(candidate), JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8')).templateHash);
  const report = { name: scope.name, at: new Date().toISOString(), status: result.Status, executionStatus: result.ExecutionStatus,
    templateHash: hash(candidate), image: correctedScientificPythonImageV2,
    changes: changes.map((c: any) => ({ id: c.LogicalResourceId, action: c.Action, replacement: c.Replacement })),
    preservedResources: Object.keys(live.Resources).length - 5, executed: false };
  if (!existsSync(join(dir, 'review.json'))) save('review.json', report);
  if (mode === 'execute') {
    assert.equal(scope.name, approvedName); assert.equal(hash(candidate), approvedHash);
    assert.ok(!existsSync(join(dir, 'execute-intent.json')), 'execution already attempted: status/reconcile only');
    assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
      '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
    save('execute-intent.json', { name: approvedName, templateHash: approvedHash, at: new Date().toISOString() });
    cli(['cloudformation', 'execute-change-set', '--stack-name', stack, '--change-set-name', approvedName,
      '--client-request-token', approvedName], env);
    console.log(JSON.stringify({ executionSubmitted: true, name: approvedName, tasksStarted: 0 })); return;
  }
  console.log(JSON.stringify(report, null, 2));
}
main().catch(e => { console.error(JSON.stringify({ failed: true,
  detail: String(e.stderr ?? e.message ?? '').replace(/\b[0-9]{12}\b/g, '<account>').slice(0, 1600),
  instruction: 'Stop on AccessDenied. Reconcile durable intent; never blindly retry execution.' })); process.exitCode = 1; });
