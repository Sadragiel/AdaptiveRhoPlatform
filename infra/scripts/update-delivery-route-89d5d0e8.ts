import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { verifyDeliveryHelper } from './support/delivery-cli.js';
const run=promisify(execFile), region='us-east-1', stack='AdaptiveRhoPlatform-dev-DeliveryProbe';
const name='step14b-delivery-route-89d5d0e8';
const dir=resolve(__dirname,'../../artifacts/step14b/step14b-delivery-20260911-89d5d0e8');
const key='93048d36fbc78b12ae57f85b06d2d7c7397c6c8810fdf0d6c13e8127cfe508e2.zip';
async function cli(args:string[],env=process.env):Promise<any>{
  const r=await run('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{
    windowsHide:true,env:{...env,AWS_MAX_ATTEMPTS:'1',AWS_PAGER:''},timeout:30000,maxBuffer:4*1024*1024});
  return r.stdout.trim()?JSON.parse(r.stdout):{};
}
function reviewTemplates(old:any,next:any,plan:any){
  assert.deepEqual(Object.keys(next.Resources).sort(),['Function76856677','Logs6819BB44','Role1ABCC5F0','RoleDefaultPolicy5FFB7DAB']);
  assert.deepEqual(Object.keys(old.Resources).sort(),Object.keys(next.Resources).sort());
  const a=structuredClone(old),b=structuredClone(next);
  const oldFn=a.Resources.Function76856677.Properties,newFn=b.Resources.Function76856677.Properties;
  const oldPlan=JSON.parse(oldFn.Environment.Variables.DELIVERY_PROBE_PLAN);
  assert.equal(oldPlan.experimentId,'step14b-delivery-20260911-7b608530');
  assert.deepEqual(JSON.parse(newFn.Environment.Variables.DELIVERY_PROBE_PLAN),plan);
  assert.equal(newFn.Environment.Variables.DELIVERY_PROBE_QUEUE['Fn::Join'][1].at(-1),'/adaptive-rho-dev-execution-smoke');
  const oldEnv=JSON.stringify(oldFn.Environment).replace(JSON.stringify(oldPlan).replaceAll('"','\\"'),JSON.stringify(plan).replaceAll('"','\\"'))
    .replace('/adaptive-rho-dev-execution"','/adaptive-rho-dev-execution-smoke"');
  assert.deepEqual(JSON.parse(oldEnv),newFn.Environment);
  const oldPolicy=a.Resources.RoleDefaultPolicy5FFB7DAB.Properties.PolicyDocument;
  const expected=JSON.stringify(oldPolicy).replaceAll(oldPlan.experimentId,plan.experimentId)
    .replaceAll(new Date(oldPlan.expiresAt*1000).toISOString(),new Date(plan.expiresAt*1000).toISOString())
    .replaceAll(':adaptive-rho-dev-execution"',':adaptive-rho-dev-execution-smoke"');
  assert.deepEqual(JSON.parse(expected),b.Resources.RoleDefaultPolicy5FFB7DAB.Properties.PolicyDocument);
  assert.deepEqual(oldFn.Code.S3Bucket,newFn.Code.S3Bucket);assert.equal(newFn.Code.S3Key,key);
  for(const resource of Object.values(a.Resources) as any[])delete resource.Metadata;
  for(const resource of Object.values(b.Resources) as any[])delete resource.Metadata;
  delete oldFn.Code;delete newFn.Code;delete oldFn.Environment;delete newFn.Environment;
  delete a.Resources.RoleDefaultPolicy5FFB7DAB.Properties.PolicyDocument;
  delete b.Resources.RoleDefaultPolicy5FFB7DAB.Properties.PolicyDocument;
  assert.deepEqual(a,b,'unapproved template difference');
}
async function main(){
  const requested=process.argv[2];assert.equal(process.argv.length,3);
  assert.ok(['--inspect','--prepare-approved','--review','--execute-approved','--status','--verify',
    '--prepare-retry-approved','--review-retry','--execute-retry-approved'].includes(requested));
  const retry=requested.includes('retry');
  const mode=requested.replace('-retry','');
  const changeName=retry?`${name}-retry1`:name;
  const packetBytes=await readFile(join(dir,'packet.json'));
  assert.equal(contentHash(packetBytes),'sha256:a922f9dad8ca6dd8a466957656c5a119efa39ba06bdf6794d687561e20d3b966');
  const packet=JSON.parse(packetBytes.toString()),plan=packet.probe_plan;
  const fresh=()=>assert.ok(Math.floor(Date.now()/1000)+120<plan.expiresAt,'expired or near-expiry deployment plan');
  const identity=await cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);
  assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const account=identity.Account;assert.match(account,/^[0-9]{12}$/);
  assert.equal(account,process.env.ADAPTIVE_RHO_ACCOUNT_ID);
  assert.ok(typeof account==='string');
  const assume=async(kind:string)=>(await cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',
    `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name',name,'--duration-seconds','900'])).Credentials;
  const credentials=await assume('deploy-role');
  const env:NodeJS.ProcessEnv={...process.env,AWS_ACCESS_KEY_ID:credentials.AccessKeyId,AWS_SECRET_ACCESS_KEY:credentials.SecretAccessKey,AWS_SESSION_TOKEN:credentials.SessionToken};
  delete env.AWS_PROFILE;
  const status=(await cli(['cloudformation','describe-stacks','--stack-name',stack],env)).Stacks[0];
  assert.equal(status.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  if(mode==='--status'){console.log(JSON.stringify({status:status.StackStatus,updated:status.LastUpdatedTime}));
    const events=await cli(['cloudformation','describe-stack-events','--stack-name',stack],env);
    console.log(JSON.stringify(events.StackEvents.slice(0,12).map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,time:e.Timestamp,
      deniedAction:e.ResourceStatusReason?.match(/(?:perform:|action:)\s*([a-z0-9-]+:[A-Za-z0-9]+)/)?.[1]}))));return;}
  const cfg=await cli(['lambda','get-function-configuration','--function-name','adaptive-rho-dev-delivery-probe','--profile','adaptive-rho-deploy']);
  if(mode==='--verify'){
    assert.equal(status.StackStatus,'UPDATE_COMPLETE');
    const record=JSON.parse(await readFile(join(dir,'route-upload.json'),'utf8'));
    await verifyDeliveryHelper(plan,{accountId:account,planHash:packet.probe_plan_hash,codeSha256:record.codeSha256});
    console.log(JSON.stringify({verified:true,codeSha256:record.codeSha256,planHash:packet.probe_plan_hash,queue:'adaptive-rho-dev-execution-smoke'}));return;
  }
  fresh();assert.equal(status.StackStatus,retry?'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');assert.equal(cfg.State,'Active');assert.equal(cfg.LastUpdateStatus,'Successful');
  assert.equal(cfg.CodeSha256,'RISmhEJJCdLhEmWWluOlyq/7mjILoavwsTDIQgo13W4=');
  const oldResponse=await cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original'],env);
  const old=typeof oldResponse.TemplateBody==='string'?JSON.parse(oldResponse.TemplateBody):oldResponse.TemplateBody;
  const local=JSON.parse(await readFile(join(dir,'probe-synth',stack+'.template.json'),'utf8'));
  reviewTemplates(old,local,plan);
  if(mode==='--inspect'){console.log(JSON.stringify({localDiffPassed:true,status:status.StackStatus,oldCode:cfg.CodeSha256,mutations:false}));return;}
  if(retry){
    const record=JSON.parse(await readFile(join(dir,'route-upload.json'),'utf8'));
    assert.equal(record.codeKey,key);assert.equal(record.codeVersion,'n5Dpo8JG5yziAkDMsxz6iVCoNKVd4N8p');
    assert.equal(record.templateKey,'bf5ed40a6f10b1330d95fc0fe57c7cb9b3f40bb0605b3b1bd277f4ff0c5723e4.json');
    assert.equal(record.templateVersion,'nZK2z5MC.xYmSQ7he9O0Wy0cAubINlr9');
    const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
    const simulation=await cli(['iam','simulate-principal-policy','--profile','adaptive-rho-source',
      '--policy-source-arn',status.RoleARN,'--action-names','s3:GetObjectVersion','--resource-arns',`arn:aws:s3:::${bucket}/${key}`,
      '--context-entries',`ContextKeyName=s3:VersionId,ContextKeyValues=${record.codeVersion},ContextKeyType=string`]);
    assert.equal(simulation.EvaluationResults.length,1);assert.equal(simulation.EvaluationResults[0].EvalDecision,'allowed');
    assert.deepEqual(simulation.EvaluationResults[0].MissingContextValues,[]);
    const publisher=await assume('file-publishing-role');
    const s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:publisher.AccessKeyId,secretAccessKey:publisher.SecretAccessKey,sessionToken:publisher.SessionToken}});
    try{
      for(const [assetKey,version,hash] of [[key,record.codeVersion,'sha256:d54ebfb21e51fcf9e8c3bf99512bd8fd16a4260644cdeefbe9845da22517b81a'],
        [record.templateKey,record.templateVersion,'sha256:bf5ed40a6f10b1330d95fc0fe57c7cb9b3f40bb0605b3b1bd277f4ff0c5723e4']]){
        const asset=await s3.send(new GetObjectCommand({Bucket:bucket,Key:assetKey,VersionId:version}));
        assert.equal(asset.VersionId,version);assert.equal(contentHash(await asset.Body!.transformToByteArray()),hash);
      }
    }finally{s3.destroy();}
    const reviewed=JSON.parse(await readFile(join(dir,'route-reviewed-template.json'),'utf8'));
    assert.equal(reviewed.Resources.Function76856677.Properties.Code.S3ObjectVersion,record.codeVersion);
    reviewTemplates(old,reviewed,plan);
    if(mode==='--prepare-approved'){
      fresh();await writeFile(join(dir,'route-retry1-changeset-intent.json'),JSON.stringify({changeSet:changeName}),{flag:'wx'});
      await cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',changeName,'--change-set-type','UPDATE',
        '--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${record.templateKey}?versionId=${encodeURIComponent(record.templateVersion)}`,
        '--role-arn',status.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',changeName],env);
      console.log(JSON.stringify({retryPrepared:true,changeSet:changeName,assetsVerified:true,permissionAllowed:true,uploads:false}));return;
    }
  }
  if(mode==='--prepare-approved'){
    const zip=await readFile(join(dir,'probe-synth/delivery-route-reviewed.zip'));
    const publisher=await assume('file-publishing-role');
    const s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:publisher.AccessKeyId,secretAccessKey:publisher.SecretAccessKey,sessionToken:publisher.SessionToken}});
    try{
      await writeFile(join(dir,'route-publish-intent.json'),JSON.stringify({changeSet:name,zipHash:contentHash(zip)}),{flag:'wx'});
      const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
      const uploaded=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:zip,IfNoneMatch:'*'}));
      assert.ok(uploaded.VersionId&&uploaded.VersionId!=='null');
      local.Resources.Function76856677.Properties.Code.S3ObjectVersion=uploaded.VersionId;
      reviewTemplates(old,local,plan);
      const bytes=Buffer.from(JSON.stringify(local)),templateKey=contentHash(bytes).slice(7)+'.json';
      await writeFile(join(dir,'route-reviewed-template.json'),bytes,{flag:'wx'});
      const templateUploaded=await s3.send(new PutObjectCommand({Bucket:bucket,Key:templateKey,Body:bytes,IfNoneMatch:'*'}));
      const record={changeSet:name,codeKey:key,codeVersion:uploaded.VersionId,codeSha256:Buffer.from(contentHash(zip).slice(7),'hex').toString('base64'),templateKey,templateVersion:templateUploaded.VersionId};
      await writeFile(join(dir,'route-upload.json'),JSON.stringify(record),{flag:'wx'});
      fresh();await writeFile(join(dir,'route-changeset-intent.json'),JSON.stringify({changeSet:name}),{flag:'wx'});
      await cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE',
        '--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${templateKey}?versionId=${encodeURIComponent(templateUploaded.VersionId!)}`,
        '--role-arn',status.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name],env);
      console.log(JSON.stringify({prepared:true,...record}));
    }finally{s3.destroy();}return;
  }
  const change=await cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',changeName],env);
  assert.equal(change.Status,'CREATE_COMPLETE');assert.equal(change.ExecutionStatus,'AVAILABLE');assert.ok(!change.NextToken);
  const changes=change.Changes.map((c:any)=>c.ResourceChange);
  assert.deepEqual(changes.map((c:any)=>c.LogicalResourceId).sort(),['Function76856677','RoleDefaultPolicy5FFB7DAB']);
  for(const c of changes){assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'False');
    for(const d of c.Details??[])assert.ok(d.Target.Attribute==='Properties'&&
      (c.LogicalResourceId==='Function76856677'?['Code','Environment']:['PolicyDocument']).includes(d.Target.Name));}
  const proposed=await cli(['cloudformation','get-template','--stack-name',stack,'--change-set-name',changeName,'--template-stage','Original'],env);
  const template=typeof proposed.TemplateBody==='string'?JSON.parse(proposed.TemplateBody):proposed.TemplateBody;
  assert.deepEqual(template,JSON.parse(await readFile(join(dir,'route-reviewed-template.json'),'utf8')));reviewTemplates(old,template,plan);
  console.log(JSON.stringify({reviewPassed:true,changes:changes.map((c:any)=>({id:c.LogicalResourceId,action:c.Action,replacement:c.Replacement,properties:c.Details.map((d:any)=>d.Target.Name)}))}));
  if(mode==='--execute-approved'){
    fresh();await writeFile(join(dir,retry?'route-retry1-execute-intent.json':'route-execute-intent.json'),JSON.stringify({changeSet:changeName}),{flag:'wx'});
    await cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',changeName,'--client-request-token',changeName],env);
    console.log(JSON.stringify({executionRequested:true}));
  }
}
main().catch(e=>{const message=String(e.stderr??e.message??'');console.error(JSON.stringify({failed:true,type:e.name,
  action:message.match(/(?:perform:|action:)\s*([a-z0-9-]+:[A-Za-z0-9]+)/)?.[1],
  localAssertion:e.name==='AssertionError'?e.message:undefined,
  instruction:'Stop on failure; preserve intents; no automatic mutation retry.'}));process.exitCode=1;});
