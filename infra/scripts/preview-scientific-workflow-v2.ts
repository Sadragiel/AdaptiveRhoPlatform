import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { App } from 'aws-cdk-lib';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { AdaptiveRhoControlPlaneStack } from '../lib/control-plane-stack.js';
import { contentHash } from '../lib/cloud-worker-contract.js';

// Exact existing change-set execution separately approved by user 2026-09-13.
const stack = 'AdaptiveRhoPlatform-dev-ControlPlane', region = 'us-east-1';
const name = 'step14b-scientific-workflow-20260913';
const dir = resolve(__dirname, '../../artifacts/step14b/scientific-workflow-20260913');
const hash = (v: unknown) => contentHash(Buffer.from(JSON.stringify(v)));
function cli(args: string[], env = process.env) {
  const s = execFileSync('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    env: { ...env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return s.trim() ? JSON.parse(s) : {};
}
async function main() {
  const mode = process.argv[2]; assert.ok(['preview', 'prepare', 'review', 'execute', 'status'].includes(mode));
  assert.equal(process.argv.length, 3);
  const identity = cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account;
  const assume = (kind: string) => cli(['sts', 'assume-role', '--profile', 'adaptive-rho-deploy', '--role-arn',
    `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`, '--role-session-name', name,
    '--duration-seconds', '900']).Credentials;
  const c = assume('deploy-role');
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_ACCESS_KEY_ID: c.AccessKeyId, AWS_SECRET_ACCESS_KEY: c.SecretAccessKey,
    AWS_SESSION_TOKEN: c.SessionToken }; delete env.AWS_PROFILE;
  const state = cli(['cloudformation', 'describe-stacks', '--stack-name', stack], env).Stacks[0];
  if (mode === 'status') {
    const intent = JSON.parse(readFileSync(join(dir, 'execute-intent.json'), 'utf8'));
    const events = cli(['cloudformation', 'describe-stack-events', '--stack-name', stack], env).StackEvents
      .filter((e: any) => Date.parse(e.Timestamp) >= Date.parse(intent.at));
    const denied = events.filter((e: any) => /AccessDenied|not authorized|access denied/i.test(e.ResourceStatusReason ?? ''));
    console.log(JSON.stringify({ status: state.StackStatus, events: events.slice(0, 12).map((e: any) => ({
      id: e.LogicalResourceId, status: e.ResourceStatus, reason: e.ResourceStatusReason })) }));
    assert.equal(denied.length, 0, 'AccessDenied in deployment events: stop');
    if (state.StackStatus === 'UPDATE_COMPLETE') {
      const saved = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
      const r = cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original'], env);
      const template = typeof r.TemplateBody === 'string' ? JSON.parse(r.TemplateBody) : r.TemplateBody;
      assert.equal(hash(template), saved.templateHash);
      const active = cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', 'RUNNING', '--profile', 'adaptive-rho-deploy']);
      assert.equal(active.taskArns.length, 0);
      const report = { status: state.StackStatus, templateHash: saved.templateHash, activeTasks: 0,
        updated: state.LastUpdatedTime, verifiedAt: new Date().toISOString() };
      writeFileSync(join(dir, 'deployment-verification.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
      console.log(JSON.stringify(report));
    }
    return;
  }
  assert.equal(state.StackStatus, 'UPDATE_COMPLETE');
  assert.equal(state.RoleARN, `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const idle = () => assert.equal(cli(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution',
    '--desired-status', 'RUNNING', '--profile', 'adaptive-rho-deploy']).taskArns.length, 0);
  idle();
  const getTemplate = (extra: string[] = []) => {
    const r = cli(['cloudformation', 'get-template', '--stack-name', stack, ...extra, '--template-stage', 'Original'], env);
    return typeof r.TemplateBody === 'string' ? JSON.parse(r.TemplateBody) : r.TemplateBody;
  };
  const live = getTemplate(); mkdirSync(dir, { recursive: true });
  if (mode === 'review' || mode === 'execute') {
    const saved = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
    assert.equal(hash(live), saved.baseline);
    const change = cli(['cloudformation', 'describe-change-set', '--stack-name', stack, '--change-set-name', name], env);
    if (change.Status !== 'CREATE_COMPLETE') {
      throw new Error(`change set not ready: ${change.Status}`);
    }
    assert.equal(change.ExecutionStatus, 'AVAILABLE'); assert.ok(!change.NextToken, 'incomplete changes');
    const changes = change.Changes.map((v: any) => v.ResourceChange);
    assert.deepEqual(changes.map((r: any) => r.LogicalResourceId).sort(), saved.added.sort());
    for (const r of changes) { assert.equal(r.Action, 'Add'); assert.ok(!r.Replacement || r.Replacement === 'False'); }
    const candidate = getTemplate(['--change-set-name', name]); assert.equal(hash(candidate), saved.templateHash);
    for (const [k, v] of Object.entries(live.Resources)) assert.deepEqual(candidate.Resources[k], v);
    for (const [k, v] of Object.entries(live.Outputs ?? {})) assert.deepEqual(candidate.Outputs[k], v);
    const report = { status: change.Status, execution: change.ExecutionStatus, executed: false,
      baseline: saved.baseline, templateHash: saved.templateHash, existingResourcesUnchanged: true,
      changes: changes.map((r: any) => ({ id: r.LogicalResourceId, type: r.ResourceType, action: r.Action })), at: new Date().toISOString() };
    if (mode === 'execute') {
      assert.equal(saved.templateHash, 'sha256:c74f137030e02593ff6d70e820240abdfcf3846b827e33773bc757c546b026c2');
      assert.equal(changes.length, 32); idle(); assert.equal(hash(getTemplate()), saved.baseline);
      writeFileSync(join(dir, 'execute-intent.json'), JSON.stringify({ name, templateHash: saved.templateHash, at: new Date().toISOString() }), { flag: 'wx' });
      cli(['cloudformation', 'execute-change-set', '--stack-name', stack, '--change-set-name', change.ChangeSetId,
        '--client-request-token', `${name}-execute`], env);
      console.log(JSON.stringify({ executionSubmitted: true, name, changes: changes.length })); return;
    }
    writeFileSync(join(dir, 'review.json'), JSON.stringify(report, null, 2), { flag: 'wx' }); console.log(JSON.stringify(report)); return;
  }
  assert.ok(!existsSync(join(dir, 'intent.json')), 'publication attempted: reconcile, never replay');
  const synth = (enabled: boolean) => {
    const outdir = join(dir, enabled ? 'on' : 'off'); const app = new App({ outdir });
    new AdaptiveRhoControlPlaneStack(app, stack, { environmentName: 'dev', scientificV2: enabled, env: { region } });
    return app.synth().getStackArtifact(stack).template;
  };
  const before = synth(false), after = synth(true), next = structuredClone(live);
  for (const [k, v] of Object.entries(before.Resources)) assert.deepEqual(after.Resources[k], v);
  for (const [k, v] of Object.entries(before.Outputs ?? {})) assert.deepEqual(after.Outputs[k], v);
  const added = Object.keys(after.Resources).filter(k => !before.Resources[k]);
  const counts: Record<string, number> = {};
  for (const k of added) {
    assert.ok(k.startsWith('ScientificV2')); assert.ok(!live.Resources[k]);
    const r = after.Resources[k]; counts[r.Type] = (counts[r.Type] ?? 0) + 1; next.Resources[k] = r;
  }
  assert.deepEqual(counts, { 'AWS::SQS::Queue': 12, 'AWS::SQS::QueuePolicy': 12,
    'AWS::Logs::LogGroup': 2, 'AWS::IAM::Role': 2, 'AWS::IAM::Policy': 2,
    'AWS::Lambda::Function': 1, 'AWS::StepFunctions::StateMachine': 1 });
  next.Outputs ??= {};
  for (const k of Object.keys(after.Outputs).filter(k => !before.Outputs[k])) {
    assert.ok(k.startsWith('ScientificV2')); assert.ok(!next.Outputs[k]); next.Outputs[k] = after.Outputs[k];
  }
  // Any reference to a pre-existing resource must resolve to the same definition
  // used during synthesis; do not assume matching logical ID implies equivalence.
  function references(v: any): void {
    if (!v || typeof v !== 'object') return;
    const ids = [v.Ref, Array.isArray(v['Fn::GetAtt']) ? v['Fn::GetAtt'][0] : undefined];
    for (const id of ids) if (typeof id === 'string' && !id.startsWith('AWS::') && !added.includes(id)) {
      if (before.Resources[id]) {
        const actual = structuredClone(live.Resources[id]), expected = structuredClone(before.Resources[id]);
        // CDK path metadata is diagnostic, not referenced resource semantics.
        delete actual.Metadata; delete expected.Metadata;
        assert.deepEqual(actual, expected, `shared resource drift: ${id}`);
      }
      else assert.deepEqual(live.Parameters?.[id], before.Parameters?.[id], `parameter drift: ${id}`);
    }
    Object.values(v).forEach(references);
  }
  added.forEach(k => references(next.Resources[k]));
  const baseline = hash(live), fn = added.find(k => next.Resources[k].Type === 'AWS::Lambda::Function')!;
  const key = next.Resources[fn].Properties.Code.S3Key;
  const manifest = JSON.parse(readFileSync(join(dir, 'on', `${stack}.assets.json`), 'utf8'));
  const asset: any = Object.values(manifest.files).find((a: any) => Object.values(a.destinations).some((d: any) => d.objectKey === key));
  assert.ok(asset && asset.source.packaging === 'zip');
  const bundle = resolve(dir, 'on', asset.source.path); assert.ok(bundle.startsWith(resolve(dir, 'on') + sep));
  console.log(JSON.stringify({ baseline, added, counts, existingResourcesUnchanged: true, mode, executed: false }));
  if (mode === 'preview') return;
  const zipPath = join(dir, 'gate.zip');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Compress-Archive -LiteralPath $env:SCIENTIFIC_BUNDLE -DestinationPath $env:SCIENTIFIC_ZIP'],
    { windowsHide: true, env: { ...process.env, SCIENTIFIC_BUNDLE: join(bundle, 'index.js'), SCIENTIFIC_ZIP: zipPath } });
  const zip = readFileSync(zipPath), codeKey = `${contentHash(zip).slice(7)}.zip`;
  const p = assume('file-publishing-role');
  const s3 = new S3Client({ region, maxAttempts: 1, credentials: { accessKeyId: p.AccessKeyId,
    secretAccessKey: p.SecretAccessKey, sessionToken: p.SessionToken } });
  idle(); assert.equal(hash(getTemplate()), baseline, 'live drift before publication');
  writeFileSync(join(dir, 'intent.json'), JSON.stringify({ name, baseline, codeKey, at: new Date().toISOString() }), { flag: 'wx' });
  try {
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    const z = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: codeKey, Body: zip, IfNoneMatch: '*' }));
    assert.ok(z.VersionId && z.VersionId !== 'null');
    writeFileSync(join(dir, 'code-upload.json'), JSON.stringify({ codeKey, codeVersion: z.VersionId }), { flag: 'wx' });
    next.Resources[fn].Properties.Code.S3Key = codeKey; next.Resources[fn].Properties.Code.S3ObjectVersion = z.VersionId;
    const bytes = Buffer.from(JSON.stringify(next)), templateKey = `${contentHash(bytes).slice(7)}.json`;
    const t = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: templateKey, Body: bytes, IfNoneMatch: '*' }));
    assert.ok(t.VersionId && t.VersionId !== 'null');
    writeFileSync(join(dir, 'upload.json'), JSON.stringify({ baseline, added, codeKey, codeVersion: z.VersionId,
      templateKey, templateVersion: t.VersionId, templateHash: contentHash(bytes) }), { flag: 'wx' });
    cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', name, '--change-set-type', 'UPDATE',
      '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${templateKey}?versionId=${encodeURIComponent(t.VersionId!)}`,
      '--role-arn', state.RoleARN, '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', name,
      '--parameters', ...state.Parameters.map((v: any) => `ParameterKey=${v.ParameterKey},UsePreviousValue=true`)], env);
    console.log(JSON.stringify({ prepared: true, name, executed: false }));
  } finally { s3.destroy(); }
}
main().catch(e => { console.error(String(e?.stderr ?? e?.message ?? e).replace(/\b\d{12}\b/g, '<account>')); process.exitCode = 1; });
