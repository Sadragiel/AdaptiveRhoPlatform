/** Scoped prepare/review only. No execution or invocation capability. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {addFinalizerResourcesV2,finalizerResourcesV2} from '../lib/scientific-finalizer-resources-v2.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/finalizer-changeset-20260914');
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const baseline='sha256:7fd1dc508d7136bfe7a49de2c30ecfa1b5f76f96bc5e51fc6946eadbf3541c59';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
function save(name:string,value:unknown){const fd=openSync(join(dir,name),'wx');try{writeFileSync(fd,JSON.stringify(value,null,2));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){const s=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1',AWS_PAGER:''}});return s.trim()?JSON.parse(s):{};}
async function main(){
 const mode=process.argv[2];assert.equal(process.argv.length,3);assert.ok(['prepare','review'].includes(mode));
 mkdirSync(dir,{recursive:true});
 if(!existsSync(join(dir,'scope.json'))){assert.equal(mode,'prepare');save('scope.json',{name:'step14b-finalizer-'+randomUUID().replaceAll('-',''),baseline,executeAuthorized:false});}
 const scope=JSON.parse(readFileSync(join(dir,'scope.json'),'utf8'));assert.equal(scope.baseline,baseline);assert.equal(scope.executeAuthorized,false);
 assert.match(scope.name,/^step14b-finalizer-[a-f0-9]{32}$/);
 if(mode==='prepare')assert.ok(!existsSync(join(dir,'upload-intent.json')),'existing intent: reconcile, never replay');
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const account=id.Account;assert.match(account,/^[0-9]{12}$/);
 const assume=(kind:string)=>cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name',scope.name,'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');
 assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
 const template=(extra:string[]=[])=>{const r=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env);return typeof r.TemplateBody==='string'?JSON.parse(r.TemplateBody):r.TemplateBody;};
 const live=template();assert.equal(hash(live),baseline);assert.equal(Object.keys(live.Resources).length,66);
 const p=read('docs/aws/step14b-finalizer-deployment-proposal.json'),zip=read(p.zip_receipt);assert.equal(p.baseline_hash,baseline);
 const pin={functionArn:p.validator_arn_template.replace('<ACCOUNT_ID>',account),codeHash:p.validator_code_hash};
 const v=cli(['lambda','get-function','--function-name',pin.functionArn,'--profile','adaptive-rho-deploy']);
 assert.equal(v.Configuration.Version,'1');assert.equal(v.Configuration.State,'Active');assert.equal(v.Configuration.Environment.Variables.VALIDATOR_SCOPE_HASH,p.scope_hash);
 assert.equal(v.Code.ResolvedImageUri,`${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${pin.codeHash}`);
 assert.equal(cli(['lambda','get-function-concurrency','--function-name','adaptive-rho-dev-scientific-validator','--profile','adaptive-rho-deploy']).ReservedConcurrentExecutions,1);
 assert.equal(cli(['logs','describe-log-groups','--log-group-name-prefix','/adaptive-rho/dev/scientific-v2/finalizer','--profile','adaptive-rho-deploy']).logGroups.length,0);
 assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING','--profile','adaptive-rho-deploy']).taskArns.length,0);
 const pub=assume('file-publishing-role'),bucket=`cdk-hnb659fds-assets-${account}-${region}`;
 const s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 try{
  const artifact=await s3.send(new GetObjectCommand({Bucket:bucket,Key:zip.key,VersionId:zip.version_id,ExpectedBucketOwner:account}));
  const bytes=await artifact.Body!.transformToByteArray();assert.equal(bytes.length,zip.bytes);assert.equal(contentHash(bytes),'sha256:'+zip.sha256);
  const input={account,campaignId:p.campaign_id,configurationHash:p.configuration_hash,scopeHash:p.scope_hash,pin,timeoutSeconds:p.timeout_seconds,
   code:{bucket,key:zip.key,versionId:zip.version_id,sha256Base64:zip.checksum_sha256_base64}};
  const next=addFinalizerResourcesV2(live,input),additions=finalizerResourcesV2(input),digest=hash(next);
  for(const [key,value]of Object.entries(live.Resources))assert.deepEqual(next.Resources[key],value);
  for(const key of Object.keys(live))if(key!=='Resources')assert.deepEqual(next[key],live[key]);
  if(mode==='prepare'){
   const body=Buffer.from(JSON.stringify(next)),key=digest.slice(7)+'.json';assert.ok(body.length<1000000);
   save('upload-intent.json',{name:scope.name,baseline,templateHash:digest,key,at:new Date().toISOString()});
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account}));assert.ok(put.VersionId&&put.VersionId!=='null');
   const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(contentHash(await check.Body!.transformToByteArray()),digest);
   save('upload.json',{key,version:put.VersionId,templateHash:digest});assert.equal(hash(template()),baseline);
   save('create-intent.json',{name:scope.name,templateHash:digest,at:new Date().toISOString()});
   cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',scope.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',scope.name,'--parameters',...state.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)],env);
   console.log(JSON.stringify({submitted:true,executed:false,name:scope.name,templateHash:digest}));return;
  }
  const r=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name],env);
  if(r.Status!=='CREATE_COMPLETE'){console.log(JSON.stringify({status:r.Status,reason:r.StatusReason,executed:false}));return;}
  assert.equal(r.ExecutionStatus,'AVAILABLE');assert.ok(!r.NextToken);
  const changes=r.Changes.map((x:any)=>x.ResourceChange);assert.equal(changes.length,4);
  assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),Object.keys(additions).sort());
  for(const x of changes){assert.equal(x.Action,'Add');assert.equal(x.ResourceType,(additions as any)[x.LogicalResourceId].Type);}
  assert.equal(hash(template(['--change-set-name',scope.name])),digest);
  const report={name:scope.name,templateHash:digest,baseline,preservedResources:66,changes:changes.map((x:any)=>({id:x.LogicalResourceId,type:x.ResourceType,action:x.Action})),executed:false,at:new Date().toISOString()};
  if(!existsSync(join(dir,'review.json')))save('review.json',report);console.log(JSON.stringify(report,null,2));
 }finally{s3.destroy();}
}
main().catch(e=>{console.error(e?.stderr?.toString()||e?.message||'preparation failed');process.exitCode=1;});
