import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
const run = promisify(execFile), region = 'us-east-1';
const stack = 'AdaptiveRhoPlatform-dev-DeliveryProbe', name = 'step14b-delivery-preview-c0898dfc';
const dir = resolve(__dirname, '../../artifacts/step14b/step14b-delivery-20260911-c0898dfc');
async function cli(args: string[], env = process.env) {
  return JSON.parse((await run('aws', [...args, '--output', 'json'], { windowsHide: true,
    env: { ...env, AWS_PAGER: '', AWS_MAX_ATTEMPTS: '1' }, timeout: 30000, maxBuffer: 4*1024*1024 })).stdout);
}
async function main() {
  assert.deepEqual(process.argv.slice(2), ['--create-approved-preview']);
  const packetBytes = await readFile(join(dir, 'packet.json'));
  assert.equal(contentHash(packetBytes), 'sha256:3910a3b9e6e7546d555f55541e71b299ab7d9e27aa5640a1d42e6a17b0907feb');
  const packet = JSON.parse(packetBytes.toString());
  const fresh = () => assert.ok(Math.floor(Date.now()/1000) < packet.probe_plan.expiresAt, 'proposal expired');
  fresh();
  const bytes = await readFile(join(dir, 'probe-synth/AdaptiveRhoPlatform-dev-DeliveryProbe.template.json'));
  assert.equal(contentHash(bytes), 'sha256:1647739647a421f9d0077a18b0a999728039ff19e4dd0acde0a0e327863e3d10');
  const template = JSON.parse(bytes.toString());
  assert.deepEqual(Object.keys(template.Resources).sort(), ['Function76856677','Logs6819BB44','Role1ABCC5F0','RoleDefaultPolicy5FFB7DAB']);
  assert.deepEqual(JSON.parse(template.Resources.Function76856677.Properties.Environment.Variables.DELIVERY_PROBE_PLAN), packet.probe_plan);
  const codeKey = '82d83ef762bc9a7878801dd2cbe46c6458a91d56638733cba9c7de3cd6d6ddc9.zip';
  assert.equal(template.Resources.Function76856677.Properties.Code.S3Key, codeKey);
  const oldDir = resolve(__dirname, '../../artifacts/step14b/step14b-delivery-20260911-5036cecc');
  const oldZip = await readFile(join(oldDir,'probe-synth/delivery-probe-reviewed.zip'));
  assert.equal(contentHash(oldZip),'sha256:4484a684424909d2e112659696e3a5caaffb9a320ba1abf0b130c8420a35dd6e');
  assert.deepEqual(await readFile(join(dir,'probe-synth/asset.'+codeKey.slice(0,-4)+'/index.js')),
    await readFile(join(oldDir,'probe-synth/asset.'+codeKey.slice(0,-4)+'/index.js')));
  const identity = await cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account = identity.Account; assert.match(account, /^[0-9]{12}$/);
  const assume = async (kind: string) => (await cli(['sts','assume-role','--profile','adaptive-rho-deploy',
    '--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,
    '--role-session-name','step14b-delivery-preview','--duration-seconds','900'])).Credentials;
  const deploy = await assume('deploy-role');
  const env = { ...process.env, AWS_ACCESS_KEY_ID: deploy.AccessKeyId, AWS_SECRET_ACCESS_KEY: deploy.SecretAccessKey,
    AWS_SESSION_TOKEN: deploy.SessionToken };
  const current = (await cli(['cloudformation','describe-stacks','--stack-name',stack,'--region',region],env)).Stacks[0];
  assert.equal(current.StackStatus, 'REVIEW_IN_PROGRESS');
  assert.deepEqual((await cli(['cloudformation','describe-stack-resources','--stack-name',stack,'--region',region],env)).StackResources, []);
  const execution = (await cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--region',region],env)).Stacks[0];
  assert.equal(execution.StackStatus,'UPDATE_COMPLETE');
  assert.equal(execution.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const publish = await assume('file-publishing-role');
  const s3 = new S3Client({ region, maxAttempts:1, credentials: { accessKeyId:publish.AccessKeyId,
    secretAccessKey:publish.SecretAccessKey,sessionToken:publish.SessionToken } });
  try {
    const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
    // Reuse byte-identical existing asset. No overwrite or duplicate ZIP upload.
    const existing = await s3.send(new GetObjectCommand({ Bucket:bucket,Key:codeKey }));
    const existingBytes = await existing.Body!.transformToByteArray();
    assert.equal(existing.VersionId,'s5kDF3bmgoaDr3Fm5V8hCFfulb69YyD8');
    assert.equal(existing.ContentLength, oldZip.length);
    assert.equal(contentHash(existingBytes),
      'sha256:4484a684424909d2e112659696e3a5caaffb9a320ba1abf0b130c8420a35dd6e');
    fresh();
    const templateKey = contentHash(bytes).slice(7)+'.json';
    const uploaded = await s3.send(new PutObjectCommand({ Bucket:bucket,Key:templateKey,Body:bytes,IfNoneMatch:'*' }));
    assert.ok(uploaded.VersionId && uploaded.VersionId !== 'null');
    fresh();
    await cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,
      '--change-set-type','CREATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${templateKey}`,
      '--role-arn',execution.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
      '--description','Approved preview only; fresh delivery plan. Do not execute.','--region',region],env);
    await writeFile(join(dir,'preview-upload.json'),JSON.stringify({ stack,change_set:name,codeKey,
      codeVersion:existing.VersionId,codeReused:true,templateKey,templateVersion:uploaded.VersionId,
      status:'CREATED_NOT_EXECUTED' },null,2),{flag:'wx'});
    console.log(JSON.stringify({change_set:name,templateKey,codeReused:true,status:'CREATED_NOT_EXECUTED'}));
  } finally { s3.destroy(); }
}
main().catch(e=>{console.error(JSON.stringify({failed:true,errorType:e.name,
  instruction:'Do not retry mutations; inspect exact partial state read-only.'}));process.exitCode=1;});
