/** Approved preview only: no ExecuteChangeSet or runtime invocation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {finalizerCodeUpdateV2} from '../lib/scientific-finalizer-code-update-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/finalizer-envelope-preview-20260915');
const baseline='sha256:a20a69ad1f8b51f7fd418c5200cbd96621159f1e7787e40c94a834f3dcb8d61e',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function save(name:string,v:any){const fd=openSync(join(dir,name),'wx');try{writeFileSync(fd,JSON.stringify(v,null,2));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
async function main(){
 const mode=process.argv[2];assert.ok(['prepare','review'].includes(mode));assert.equal(process.argv.length,3);
 mkdirSync(dir,{recursive:true});if(!existsSync(join(dir,'scope.json'))){assert.equal(mode,'prepare');save('scope.json',{name:'step14b-envelope-'+randomUUID().replaceAll('-',''),baseline});}
 const scope=JSON.parse(readFileSync(join(dir,'scope.json'),'utf8'));assert.equal(scope.baseline,baseline);
 if(mode==='prepare')assert.ok(!existsSync(join(dir,'upload-intent.json')),'reconcile existing intent; never replay');
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const account=id.Account;assert.match(account,/^[0-9]{12}$/);
 const assume=(kind:string)=>cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name',scope.name,'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 const getTemplate=(extra:string[]=[])=>{const r=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env);return typeof r.TemplateBody==='string'?JSON.parse(r.TemplateBody):r.TemplateBody;};
 const live=getTemplate();assert.equal(hash(live),baseline);assert.equal(Object.keys(live.Resources).length,70);
 assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING','--profile','adaptive-rho-deploy']).taskArns.length,0);
 const p=read('docs/aws/step14b-finalizer-deployment-proposal.json'),old=read(p.zip_receipt),zip=read('docs/aws/step14b-finalizer-envelope-zip-publication.json');
 assert.equal(zip.sha256,'64512111d96537a9be7e46857deb77adbb03fac0385a512810b2e14c0cd95d62');
 const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;
 const input=(z:any)=>({account,campaignId:p.campaign_id,configurationHash:p.configuration_hash,scopeHash:p.scope_hash,pin:{functionArn:p.validator_arn_template.replace('<ACCOUNT_ID>',account),codeHash:p.validator_code_hash},timeoutSeconds:120,code:{bucket,key:z.key,versionId:z.version_id,sha256Base64:z.checksum_sha256_base64}});
 const {template:next,versionLogicalId}=finalizerCodeUpdateV2(live,input(old),input(zip)),digest=hash(next);
 for(const [k,v]of Object.entries(live.Resources))if(k!=='ScientificV2FinalizerFunction')assert.deepEqual(next.Resources[k],v);
 const pub=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 try{
 const artifact=await s3.send(new GetObjectCommand({Bucket:bucket,Key:zip.key,VersionId:zip.version_id,ExpectedBucketOwner:account}));const bytes=await artifact.Body!.transformToByteArray();assert.equal(bytes.length,zip.bytes);assert.equal(contentHash(bytes),'sha256:'+zip.sha256);
 if(mode==='prepare'){
 const body=Buffer.from(JSON.stringify(next)),key=digest.slice(7)+'.json';assert.ok(body.length<1000000);save('upload-intent.json',{name:scope.name,key,templateHash:digest});
 const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account}));assert.ok(put.VersionId&&put.VersionId!=='null');
 save('upload.json',{key,version:put.VersionId,templateHash:digest});
 const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(contentHash(await check.Body!.transformToByteArray()),digest);assert.equal(hash(getTemplate()),baseline);
 save('create-intent.json',{name:scope.name,templateHash:digest});
 cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',scope.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',scope.name,...(state.Parameters?.length?['--parameters',...state.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[])],env);
 console.log(JSON.stringify({submitted:true,name:scope.name,executed:false}));return;
 }
 const r=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name],env);if(r.Status!=='CREATE_COMPLETE'){console.log(JSON.stringify({status:r.Status,reason:r.StatusReason}));return;}
 assert.equal(r.ExecutionStatus,'AVAILABLE');assert.ok(!r.NextToken);const changes=r.Changes.map((x:any)=>x.ResourceChange);assert.equal(changes.length,2);
 const fn=changes.find((x:any)=>x.LogicalResourceId==='ScientificV2FinalizerFunction'),ver=changes.find((x:any)=>x.LogicalResourceId===versionLogicalId);
 assert.equal(fn?.Action,'Modify');assert.equal(fn.Replacement,'False');assert.equal(fn.ResourceType,'AWS::Lambda::Function');assert.equal(ver?.Action,'Add');assert.equal(ver.ResourceType,'AWS::Lambda::Version');assert.equal(hash(getTemplate(['--change-set-name',scope.name])),digest);
 const report={name:scope.name,baseline,templateHash:digest,unchangedExistingResources:69,changes:changes.map((x:any)=>({id:x.LogicalResourceId,action:x.Action,replacement:x.Replacement})),executed:false};if(!existsSync(join(dir,'review.json')))save('review.json',report);console.log(JSON.stringify(report));
 }finally{s3.destroy();}
}
main().catch(e=>{console.error(e?.stderr?.toString()||e?.message);process.exitCode=1;});
