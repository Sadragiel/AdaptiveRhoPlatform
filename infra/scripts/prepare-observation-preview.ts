/** User-approved template upload/change-set preparation ONLY. Never executes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {scientificObservationResourcesV2,addScientificObservationResourcesV2} from '../lib/scientific-observation-resources-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observation-preview-20260915');
const baseline='sha256:cd5cec3aa5986615018c4eac4243e4bf8e7ccdf73b67cfe5699335a80a9a5343',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8')),hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const save=(name:string,v:any)=>writeFileSync(join(dir,name),JSON.stringify(v,null,2),{flag:'wx'});
let operation='local';
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
async function main(){
 const mode=process.argv[2];assert.ok(['prepare','review'].includes(mode));assert.equal(process.argv.length,3);
 mkdirSync(dir,{recursive:true});if(!existsSync(join(dir,'scope.json'))){assert.equal(mode,'prepare');save('scope.json',{name:'step14b-observation-'+randomUUID().replaceAll('-',''),baseline});}
 const intent=JSON.parse(readFileSync(join(dir,'scope.json'),'utf8'));assert.equal(intent.baseline,baseline);
 if(mode==='prepare')assert.ok(!existsSync(join(dir,'upload-intent.json')),'existing upload intent: reconcile, never replay');
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const account=id.Account;assert.match(account,/^[0-9]{12}$/);
 const assume=(kind:string)=>cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name',intent.name,'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 const template=(extra:string[]=[])=>{const r=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env);return typeof r.TemplateBody==='string'?JSON.parse(r.TemplateBody):r.TemplateBody;};
 const live=template();assert.equal(hash(live),baseline);assert.equal(Object.keys(live.Resources).length,74);
 const p=read('docs/aws/step14b-observation-deployment-proposal.json'),scope=read(p.scope_source),receipt=read(p.artifact_source);
 assert.equal(p.campaign_id,scope.campaign_id);assert.equal(p.configuration_hash,scope.configuration_hash);
 const observerPlan={...p.observer_budget,functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:${p.planned_versions.observer}`,
 workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:${p.planned_versions.observer_workflow}`};
 const pins={dispatcherArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:${p.planned_versions.dispatcher}`,
 observer:{account,campaignId:p.campaign_id,configurationHash:p.configuration_hash,scopeHash:scope.scope_hash,
 pin:{functionArn:scope.validator_arn_template.replace('<ACCOUNT_ID>',account),codeHash:scope.validator_code_hash},observerPlan,availableMicroUsd:p.observer_available_micro_usd}};
 const code=(kind:string)=>{const x=receipt.objects.find((o:any)=>o.kind===kind);assert.equal(x.verified_by_exact_version_read,true);assert.equal(Buffer.from(x.checksum_sha256_base64,'base64').toString('hex'),x.sha256);
 return {bucket:receipt.bucket_template.replace('<ACCOUNT_ID>',account),key:x.key,versionId:x.version_id,sha256Base64:x.checksum_sha256_base64};};
 const input={pins,observerCode:code('observer'),dispatcherCode:code('dispatcher')};
 const additions=scientificObservationResourcesV2(input),next=addScientificObservationResourcesV2(live,input),digest=hash(next);
 assert.equal(Object.keys(additions).length,11);assert.equal(Object.keys(next.Resources).length,85);
 for(const [k,v]of Object.entries(live.Resources))assert.deepEqual(next.Resources[k],v);
 for(const k of Object.keys(live))if(k!=='Resources')assert.deepEqual(next[k],live[k]);
 if(mode==='prepare'){
 const pub=assume('file-publishing-role'),bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 try{
 for(const code of [input.observerCode,input.dispatcherCode]){operation='s3:GetObjectVersion ZIP';const get=await s3.send(new GetObjectCommand({Bucket:code.bucket,Key:code.key,VersionId:code.versionId,ExpectedBucketOwner:account}));assert.equal(get.VersionId,code.versionId);assert.equal(contentHash(await get.Body!.transformToByteArray()),'sha256:'+Buffer.from(code.sha256Base64,'base64').toString('hex'));}
 const body=Buffer.from(JSON.stringify(next)),key=digest.slice(7)+'.json';assert.ok(body.length<1000000);
 save('upload-intent.json',{name:intent.name,key,templateHash:digest});operation='s3:PutObject template';
 const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(digest.slice(7),'hex').toString('base64')}));assert.ok(put.VersionId&&put.VersionId!=='null');save('upload.json',{key,version:put.VersionId,templateHash:digest});
 operation='s3:GetObjectVersion template';const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(contentHash(await check.Body!.transformToByteArray()),digest);assert.equal(hash(template()),baseline);
 save('create-intent.json',{name:intent.name,templateHash:digest});cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',intent.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',intent.name,...(state.Parameters?.length?['--parameters',...state.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[])],env);
 console.log(JSON.stringify({submitted:true,name:intent.name,executed:false}));
 }finally{s3.destroy();}return;
 }
 const r=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',intent.name],env);if(r.Status!=='CREATE_COMPLETE'){console.log(JSON.stringify({status:r.Status,reason:r.StatusReason}));return;}
 assert.equal(r.ExecutionStatus,'AVAILABLE');assert.ok(!r.NextToken);const changes=r.Changes.map((x:any)=>x.ResourceChange);assert.equal(changes.length,11);assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),Object.keys(additions).sort());
 for(const x of changes){assert.equal(x.Action,'Add');assert.equal(x.ResourceType,(additions as any)[x.LogicalResourceId].Type);}
 assert.equal(hash(template(['--change-set-name',intent.name])),digest);
 const report={name:intent.name,baseline,templateHash:digest,preservedResources:74,changes:changes.map((x:any)=>({id:x.LogicalResourceId,type:x.ResourceType,action:x.Action})),executed:false};if(!existsSync(join(dir,'review.json')))save('review.json',report);console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(JSON.stringify({operation,error:e?.stderr?.toString()||e?.message,stopped:true}));process.exitCode=1;});
