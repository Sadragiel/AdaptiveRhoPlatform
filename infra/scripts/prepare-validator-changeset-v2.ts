/** User-authorized prepare/review ONLY. Deliberately no execute mode. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {addValidatorResourcesV2,validatorResourcesV2} from '../lib/scientific-validator-resources-v2.js';
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/validator-changeset-20260914');
const baseline='sha256:fe3663e8a40bec4f6420d6b7c9c7c2bd0e93700291bad6f425f1a391f88c489d';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
function save(name:string,value:unknown){const fd=openSync(join(dir,name),'wx');try{writeFileSync(fd,JSON.stringify(value,null,2));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){const text=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{
 encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1',AWS_PAGER:''}});return text.trim()?JSON.parse(text):{};}
async function main(){
 const mode=process.argv[2];assert.equal(process.argv.length,3);assert.ok(['prepare','review'].includes(mode));
 mkdirSync(dir,{recursive:true});
 if(!existsSync(join(dir,'scope.json'))){assert.equal(mode,'prepare');save('scope.json',{name:'step14b-validator-'+randomUUID().replaceAll('-',''),baseline,executeAuthorized:false});}
 const scope=JSON.parse(readFileSync(join(dir,'scope.json'),'utf8'));assert.equal(scope.baseline,baseline);assert.equal(scope.executeAuthorized,false);
 assert.match(scope.name,/^step14b-validator-[a-f0-9]{32}$/);
 if(mode==='prepare')assert.ok(!existsSync(join(dir,'upload-intent.json')),'intent exists: reconcile only');
 const identity=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const account=identity.Account;assert.match(account,/^[0-9]{12}$/);
 const assume=(kind:string)=>cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name',scope.name,'--duration-seconds','900']).Credentials;
 const credentials=assume('deploy-role');const env:NodeJS.ProcessEnv={...process.env,AWS_ACCESS_KEY_ID:credentials.AccessKeyId,AWS_SECRET_ACCESS_KEY:credentials.SecretAccessKey,AWS_SESSION_TOKEN:credentials.SessionToken};delete env.AWS_PROFILE;
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');
 assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
 const template=(extra:string[]=[])=>{const r=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env);return typeof r.TemplateBody==='string'?JSON.parse(r.TemplateBody):r.TemplateBody;};
 const live=template();assert.equal(hash(live),baseline,'unexpected live template drift');
 const prepared=JSON.parse(readFileSync(join(root,'docs/aws/step14b-validator-cloud-preparation.json'),'utf8'));
 assert.equal(contentHash(readFileSync(join(root,prepared.package,'validator-scope.json'))),prepared.scopeHash);
 const input={account,campaignId:prepared.campaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,imageDigest:prepared.imageManifestDigest,timeoutSeconds:60};
 const next=addValidatorResourcesV2(live,input),additions=validatorResourcesV2(input);
 for(const [id,value]of Object.entries(live.Resources))assert.deepEqual(next.Resources[id],value);
 for(const key of Object.keys(live))if(key!=='Resources')assert.deepEqual(next[key],live[key]);
 const digest=hash(next);const remote=cli(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageDigest=${input.imageDigest}`,'--profile','adaptive-rho-deploy']);
 assert.equal(remote.imageDetails.length,1);assert.equal(remote.imageDetails[0].imageDigest,input.imageDigest);
 assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING','--profile','adaptive-rho-deploy']).taskArns.length,0);
 if(mode==='prepare'){
  const pub=assume('file-publishing-role'),bucket=`cdk-hnb659fds-assets-${account}-${region}`;
  const s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
  const bytes=Buffer.from(JSON.stringify(next)),key=digest.slice(7)+'.json';assert.ok(bytes.length<1000000);
  save('upload-intent.json',{name:scope.name,baseline,templateHash:digest,key,at:new Date().toISOString()});
  try{
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:account}));assert.ok(put.VersionId&&put.VersionId!=='null');
   const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(contentHash(await get.Body!.transformToByteArray()),digest);
   save('upload.json',{key,version:put.VersionId,templateHash:digest});
   assert.equal(hash(template()),baseline,'baseline changed before create');
   save('create-intent.json',{name:scope.name,templateHash:digest,at:new Date().toISOString()});
   cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',scope.name,'--change-set-type','UPDATE',
    '--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,
    '--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',scope.name,
    '--parameters',...state.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)],env);
  }finally{s3.destroy();}
  console.log(JSON.stringify({submitted:true,executed:false,name:scope.name,templateHash:digest}));return;
 }
 const r=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name],env);
 if(r.Status!=='CREATE_COMPLETE'){console.log(JSON.stringify({status:r.Status,reason:r.StatusReason,executed:false}));return;}
 assert.equal(r.ExecutionStatus,'AVAILABLE');assert.ok(!r.NextToken,'unexpected pagination');
 const changes=r.Changes.map((v:any)=>v.ResourceChange);assert.equal(changes.length,4);
 assert.deepEqual(changes.map((v:any)=>v.LogicalResourceId).sort(),Object.keys(additions).sort());
 for(const c of changes){assert.equal(c.Action,'Add');assert.equal(c.ResourceType,(additions as any)[c.LogicalResourceId].Type);}
 assert.equal(hash(template(['--change-set-name',scope.name])),digest);
 const report={name:scope.name,templateHash:digest,baseline,preservedResources:Object.keys(live.Resources).length,
  changes:changes.map((c:any)=>({id:c.LogicalResourceId,type:c.ResourceType,action:c.Action})),executed:false,at:new Date().toISOString(),
  deploymentGate:'ECR repository policy absent; separate review/authority required before execution'};
 if(!existsSync(join(dir,'review.json')))save('review.json',report);console.log(JSON.stringify(report,null,2));
}
main().catch(e=>{console.error(e?.stderr?.toString()||e?.message||'preparation failed');process.exitCode=1;});
