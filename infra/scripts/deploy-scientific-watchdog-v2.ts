import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { App } from 'aws-cdk-lib';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
const stack = 'AdaptiveRhoPlatform-dev-ExecutionPlane', region = 'us-east-1';
const retry = process.argv.includes('--retry1');
const recovery = process.argv.includes('--recovery');
const name = recovery ? 'step14b-watchdog-recovery-20260913' : 'step14b-scientific-watchdog-20260913' + (retry ? '-retry1' : '');
const dir = resolve(__dirname, recovery ? '../../artifacts/step14b/watchdog-recovery-20260913' : '../../artifacts/step14b/scientific-watchdog-20260913');
const fn = 'Watchdog5D8A444B', policy = 'WatchdogRoleDefaultPolicy9C5B5B24';
const baseline = recovery ? 'sha256:0a74c9c4ffd9a862edd677d3fdcc133f4a420be0c5386eb62b23c3dda3a45291' : 'sha256:931cbafd5c6ab20f9fa8896404272cf19e95f085496786092ca6b8ee7f86adf6';
function cli(args: string[], env = process.env) {
  const result = execFileSync('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    env: { ...env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return result.trim() ? JSON.parse(result) : {};
}
const hash = (v: unknown) => contentHash(Buffer.from(JSON.stringify(v)));
async function main() {
  const mode = process.argv[2]; assert.ok(['prepare', 'review', 'execute', 'status', 'verify'].includes(mode));
  assert.deepEqual(process.argv.slice(3), recovery ? ['--recovery'] : retry ? ['--retry1'] : []);
  // Recovery execution approved by user after exact version-read policy v16 verification.
  const identity = cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account;
  const assume = (kind: string) => cli(['sts', 'assume-role', '--profile', 'adaptive-rho-deploy', '--role-arn',
    `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,
    '--role-session-name', name, '--duration-seconds', '900']).Credentials;
  const cred = assume('deploy-role');
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_ACCESS_KEY_ID: cred.AccessKeyId, AWS_SECRET_ACCESS_KEY: cred.SecretAccessKey,
    AWS_SESSION_TOKEN: cred.SessionToken }; delete env.AWS_PROFILE;
  const state = cli(['cloudformation', 'describe-stacks', '--stack-name', stack], env).Stacks[0];
  if (mode === 'status') {
    console.log(JSON.stringify({ status: state.StackStatus }));
    const events = cli(['cloudformation', 'describe-stack-events', '--stack-name', stack], env).StackEvents;
    console.log(JSON.stringify(events.slice(0, 12).map((e: any) => ({ id: e.LogicalResourceId, status: e.ResourceStatus,
      time: e.Timestamp, deniedAction: e.ResourceStatusReason?.match(/(?:perform:|action:)\s*([\w-]+:\w+)/)?.[1] })))); return;
  }
  if (mode === 'verify') {
    assert.equal(state.StackStatus, 'UPDATE_COMPLETE');
    const saved = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
    const t = cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original'], env);
    const template = typeof t.TemplateBody === 'string' ? JSON.parse(t.TemplateBody) : t.TemplateBody;
    assert.equal(hash(template), saved.templateHash);
    const config = cli(['lambda', 'get-function-configuration', '--function-name', 'adaptive-rho-dev-execution-watchdog',
      '--profile', 'adaptive-rho-deploy']);
    assert.equal(config.State, 'Active'); assert.equal(config.LastUpdateStatus, 'Successful');
    assert.equal(config.CodeSha256, Buffer.from(saved.codeSha256, 'hex').toString('base64'));
    const health = cli(['dynamodb', 'get-item', '--table-name', 'adaptive-rho-dev-control-metadata', '--consistent-read',
      '--key', JSON.stringify({ pk: { S: 'WATCHDOG' }, sk: { S: 'HEALTH' } }), '--projection-expression', 'last_success',
      '--profile', 'adaptive-rho-deploy']);
    const last = Number(health.Item?.last_success?.N), now = Math.floor(Date.now() / 1000);
    const tasks = cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
      '--profile', 'adaptive-rho-deploy']);
    assert.equal(tasks.taskArns.length, 0);
    const healthy = Number.isSafeInteger(last) && last <= now && now - last <= 90
      && last * 1000 > Date.parse(config.LastModified);
    const report = { stackStatus: state.StackStatus, templateHashVerified: true, codeHashVerified: true,
      lastModified: config.LastModified, heartbeatAt: last, heartbeatAgeSeconds: now - last,
      postUpdateHeartbeatHealthy: healthy, activeTasks: 0, observedAt: new Date().toISOString() };
    console.log(JSON.stringify(report));
    if (healthy) writeFileSync(join(dir, recovery ? 'recovery-verification.json' : 'retry1-verification.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
    return;
  }
  assert.equal(state.StackStatus, retry ? 'UPDATE_ROLLBACK_COMPLETE' : 'UPDATE_COMPLETE');
  assert.equal(state.RoleARN, `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const idle = () => {
    const tasks = cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING',
      '--profile', 'adaptive-rho-deploy']); assert.equal(tasks.taskArns.length, 0, 'active tasks prohibit update');
  };
  idle();
  const response = cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original'], env);
  const live = typeof response.TemplateBody === 'string' ? JSON.parse(response.TemplateBody) : response.TemplateBody;
  assert.equal(hash(live), baseline, 'live template drift');
  mkdirSync(dir, { recursive: true });
  if (mode === 'prepare' && retry) {
    const prior = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
    assert.equal(prior.templateKey, '0a74c9c4ffd9a862edd677d3fdcc133f4a420be0c5386eb62b23c3dda3a45291.json');
    assert.equal(prior.codeVersion, 'xJOVO3rTUpcmuXsuEnlSZQH08hVlDuii');
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    writeFileSync(join(dir, 'retry1-create-intent.json'), JSON.stringify({ name, baseline, at: new Date().toISOString() }), { flag: 'wx' });
    cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', name, '--change-set-type', 'UPDATE',
      '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${prior.templateKey}`, '--role-arn', state.RoleARN,
      '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', name,
      '--parameters', ...state.Parameters.map((p: any) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`)], env);
    console.log(JSON.stringify({ retryCreated: true, changeSet: name, uploads: 0, executed: false })); return;
  }
  if (mode === 'prepare') {
    assert.ok(!existsSync(join(dir, 'intent.json')), 'prepare already attempted: reconcile, do not replay');
    const app = new App({ outdir: join(dir, 'synth') });
    new ExecutionPlaneStack(app, stack, { env: { region }, scientificWatchdogV2: true });
    const assembly = app.synth();
    const local = assembly.getStackArtifact(stack).template;
    const stripped = structuredClone(local.Resources[policy]);
    const statements = stripped.Properties.PolicyDocument.Statement;
    const index = statements.findIndex((s: any) => s.Sid === 'ScientificCampaignWatchdogWrites');
    assert.ok(index >= 0); if (!recovery) statements.splice(index, 1); assert.deepEqual(stripped, live.Resources[policy]);
    const strippedFunction = structuredClone(local.Resources[fn]); strippedFunction.Properties.Code = live.Resources[fn].Properties.Code;
    assert.deepEqual(strippedFunction, live.Resources[fn]);
    const key = local.Resources[fn].Properties.Code.S3Key;
    assert.match(key, /^[a-f0-9]{64}\.zip$/);
    const manifest = JSON.parse(readFileSync(join(dir, 'synth', `${stack}.assets.json`), 'utf8'));
    const asset: any = Object.values(manifest.files).find((a: any) => Object.values(a.destinations).some((d: any) => d.objectKey === key));
    assert.ok(asset && asset.source.packaging === 'zip');
    const bundle = resolve(dir, 'synth', asset.source.path), zipPath = join(dir, 'watchdog.zip');
    assert.ok(bundle.startsWith(resolve(dir, 'synth') + require('node:path').sep));
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      'Compress-Archive -LiteralPath $env:WATCHDOG_BUNDLE -DestinationPath $env:WATCHDOG_ZIP'],
      { windowsHide: true, env: { ...process.env, WATCHDOG_BUNDLE: join(bundle, 'index.js'), WATCHDOG_ZIP: zipPath } });
    const zip = readFileSync(zipPath), codeKey = `${contentHash(zip).slice(7)}.zip`;
    const publish = assume('file-publishing-role');
    const s3 = new S3Client({ region, maxAttempts: 1, credentials: { accessKeyId: publish.AccessKeyId,
      secretAccessKey: publish.SecretAccessKey, sessionToken: publish.SessionToken } });
    writeFileSync(join(dir, 'intent.json'), JSON.stringify({ name, baseline, codeKey, created: new Date().toISOString() }), { flag: 'wx' });
    try {
      const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
      const z = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: codeKey, Body: zip, IfNoneMatch: '*' }));
      assert.ok(z.VersionId && z.VersionId !== 'null');
      const next = structuredClone(live);
      next.Resources[policy] = local.Resources[policy];
      next.Resources[fn].Properties.Code = { ...live.Resources[fn].Properties.Code, S3Key: codeKey, S3ObjectVersion: z.VersionId };
      const bytes = Buffer.from(JSON.stringify(next)), templateKey = `${contentHash(bytes).slice(7)}.json`;
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: templateKey, Body: bytes, IfNoneMatch: '*' }));
      writeFileSync(join(dir, 'upload.json'), JSON.stringify({ codeKey, codeVersion: z.VersionId, templateKey,
        codeSha256: contentHash(zip).slice(7), templateHash: contentHash(bytes) }), { flag: 'wx' });
      cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', name, '--change-set-type', 'UPDATE',
        '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${templateKey}`, '--role-arn', state.RoleARN,
        '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', name,
        '--parameters', ...state.Parameters.map((p: any) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`)], env);
      console.log(JSON.stringify({ changeSet: name, prepared: true, executed: false }));
    } finally { s3.destroy(); }
    return;
  }
  const change = cli(['cloudformation', 'describe-change-set', '--stack-name', stack, '--change-set-name', name], env);
  const changes = change.Changes?.map((c: any) => c.ResourceChange);
  console.log(JSON.stringify({ status: change.Status, execution: change.ExecutionStatus,
    changes: changes?.map((c: any) => ({ id: c.LogicalResourceId, action: c.Action, replacement: c.Replacement, scope: c.Scope,
      details: c.Details?.map((d: any) => ({ target: d.Target, evaluation: d.Evaluation,
        source: d.ChangeSource, cause: d.CausingEntity })) })) }));
  assert.equal(change.Status, 'CREATE_COMPLETE'); assert.equal(change.ExecutionStatus, 'AVAILABLE');
  const schedule = 'WatchdogScheduleC50FCB48';
  const permission = 'WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1';
  // User approved these exact dependent changes after read-only review.
  assert.deepEqual(changes.map((c: any) => c.LogicalResourceId).sort(), (recovery ? [fn, schedule, permission] : [fn, policy, schedule, permission]).sort());
  for (const c of changes) {
    assert.equal(c.Action, 'Modify');
    assert.equal(c.Replacement, c.LogicalResourceId === permission ? 'Conditional' : 'False');
    assert.deepEqual(c.Scope, ['Properties']);
    if ([schedule, permission].includes(c.LogicalResourceId)) {
      assert.equal(c.Details.length, c.LogicalResourceId === schedule ? 1 : 2);
      for (const d of c.Details) {
        assert.equal(d.Evaluation, 'Dynamic'); assert.equal(d.ChangeSource, 'ResourceAttribute');
        assert.ok([`${fn}.Arn`, `${schedule}.Arn`].includes(d.CausingEntity));
        assert.ok((c.LogicalResourceId === schedule ? ['Targets'] : ['FunctionName', 'SourceArn']).includes(d.Target.Name));
      }
    }
  }
  const recorded = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
  const candidateResponse = cli(['cloudformation', 'get-template', '--stack-name', stack, '--change-set-name', name, '--template-stage', 'Original'], env);
  const candidate = typeof candidateResponse.TemplateBody === 'string' ? JSON.parse(candidateResponse.TemplateBody) : candidateResponse.TemplateBody;
  assert.equal(hash(candidate), recorded.templateHash);
  const restored = structuredClone(candidate);
  restored.Resources[fn] = live.Resources[fn]; if (!recovery) restored.Resources[policy] = live.Resources[policy];
  assert.deepEqual(restored, live, 'unapproved template change');
  if (mode === 'execute') {
    idle();
    writeFileSync(join(dir, retry ? 'retry1-execute-intent.json' : 'execute-intent.json'), JSON.stringify({ name, at: new Date().toISOString() }), { flag: 'wx' });
    cli(['cloudformation', 'execute-change-set', '--stack-name', stack, '--change-set-name', name, '--client-request-token', name], env);
    console.log('APPROVED_WATCHDOG_UPDATE_SUBMITTED');
  }
}
main().catch(e => {
  const raw = String(e.stderr ?? e.message ?? '');
  console.error(JSON.stringify({ failed: true, type: e.name,
    detail: raw.replace(/\b[0-9]{12}\b/g, '<account>').slice(0, 1800),
    instruction: 'Stop; reconcile before retry. AccessDenied requires user action.' })); process.exitCode = 1;
});
