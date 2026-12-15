import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
const run = promisify(execFile);
const region = 'us-east-1', stack = 'AdaptiveRhoPlatform-dev-ExecutionPlane';
const name = 'step14b-coordinator-telemetry-f693b787';
const dir = resolve(__dirname, '../../artifacts/step14b/coordinator-telemetry-f693b787-3272-4525-845f-31ddf507187d');
async function cli(args: string[], env = process.env) {
  const r = await run('aws', [...args, '--output', 'json'], { env: { ...env, AWS_PAGER: '', AWS_MAX_ATTEMPTS: '1' }, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(r.stdout);
}
async function main() {
  assert.deepEqual(process.argv.slice(2), ['--create-approved-coordinator-preview']);
  const bundle = await readFile(join(dir, 'index.js'));
  assert.equal(contentHash(bundle), 'sha256:bbafac53a01a3329b4655ad5d84ac53ba99dee0a32fdee653e7f3472054374e8');
  const zip = await readFile(join(dir, 'coordinator-reviewed.zip'));
  const identity = await cli(['sts', 'get-caller-identity', '--profile', 'adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account; assert.match(account, /^[0-9]{12}$/);
  async function assume(kind: string) {
    const a = await cli(['sts', 'assume-role', '--profile', 'adaptive-rho-deploy', '--role-arn',
      `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`, '--role-session-name', 'step14b-coordinator-preview', '--duration-seconds', '900']);
    return a.Credentials;
  }
  const deploy = await assume('deploy-role');
  const env = { ...process.env, AWS_ACCESS_KEY_ID: deploy.AccessKeyId, AWS_SECRET_ACCESS_KEY: deploy.SecretAccessKey, AWS_SESSION_TOKEN: deploy.SessionToken };
  const current = (await cli(['cloudformation', 'describe-stacks', '--stack-name', stack, '--region', region], env)).Stacks[0];
  assert.equal(current.StackStatus, 'UPDATE_COMPLETE');
  assert.equal(current.RoleARN, `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const original = await cli(['cloudformation', 'get-template', '--stack-name', stack, '--template-stage', 'Original', '--region', region], env);
  const before = typeof original.TemplateBody === 'string' ? JSON.parse(original.TemplateBody) : original.TemplateBody;
  const after = structuredClone(before), target = after.Resources.CoordinatorAD296816;
  assert.equal(target.Type, 'AWS::Lambda::Function');
  assert.equal(target.Properties.FunctionName, 'adaptive-rho-dev-execution-coordinator');
  assert.ok(target.Properties.Code.S3Bucket); assert.ok(target.Properties.Code.S3Key);
  // Preserve all existing bucket references and every non-Code property.
  const publish = await assume('file-publishing-role');
  const s3 = new S3Client({ region, maxAttempts: 1, credentials: { accessKeyId: publish.AccessKeyId,
    secretAccessKey: publish.SecretAccessKey, sessionToken: publish.SessionToken } });
  try {
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    const zipKey = `${contentHash(zip).slice(7)}.zip`;
    const z = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: zipKey, Body: zip, IfNoneMatch: '*' }));
    assert.ok(z.VersionId && z.VersionId !== 'null');
    target.Properties.Code.S3Key = zipKey; target.Properties.Code.S3ObjectVersion = z.VersionId;
    const control = structuredClone(after); control.Resources.CoordinatorAD296816.Properties.Code = before.Resources.CoordinatorAD296816.Properties.Code;
    assert.deepEqual(control, before);
    const bytes = Buffer.from(JSON.stringify(after)); const templateKey = `${contentHash(bytes).slice(7)}.json`;
    const t = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: templateKey, Body: bytes, IfNoneMatch: '*' }));
    const params = current.Parameters.map((p: any) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`);
    await cli(['cloudformation', 'create-change-set', '--stack-name', stack, '--change-set-name', name,
      '--change-set-type', 'UPDATE', '--template-url', `https://${bucket}.s3.${region}.amazonaws.com/${templateKey}`,
      '--role-arn', current.RoleARN, '--capabilities', 'CAPABILITY_NAMED_IAM', '--client-token', name,
      '--description', 'Approved preview only: Coordinator Code only. Do not execute.',
      '--parameters', ...params, '--region', region], env);
    // Persist only non-secret/account-free evidence; original cloud template stays in memory.
    await writeFile(join(dir, 'preview-upload.json'), JSON.stringify({ stack, change_set: name,
      zipKey, zipVersion: z.VersionId, templateKey, templateVersion: t.VersionId,
      before_template_sha256: contentHash(Buffer.from(JSON.stringify(before))), after_template_sha256: contentHash(bytes),
      status: 'CREATED_NOT_EXECUTED' }, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ change_set: name, status: 'CREATED_NOT_EXECUTED', zipKey, templateKey }));
  } finally { s3.destroy(); }
}
main().catch(e => { console.error(JSON.stringify({ failed: true, errorType: e.name, instruction: 'Do not retry blindly; inspect uploads/change set read-only.' })); process.exitCode = 1; });
