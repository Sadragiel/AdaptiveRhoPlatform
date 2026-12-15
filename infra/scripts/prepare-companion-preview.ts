/** Explicitly approved add-only preview. No execution or runtime invocation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {addScientificCompanionV2,scientificCompanionResourcesV2} from '../lib/scientific-companion-resources-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
// Corrected Bool schema: separate immutable history from failed first preview.
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/companion-bool-preview-20260915');
const baseline='sha256:711b8676b2f6e07de27d7e2717b5edc179bd672a34d584898d72e9c0a87f9c57',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8')),hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function save(name:string,v:any){const fd=openSync(join(dir,name),'wx');try{writeFileSync(fd,JSON.stringify(v,null,2));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
async function main(){
 const mode=process.argv[2];assert.ok(['prepare','review'].includes(mode));assert.equal(process.argv.length,3);
 mkdirSync(dir,{recursive:true});if(!existsSync(join(dir,'scope.json'))){assert.equal(mode,'prepare');save('scope.json',{name:'step14b-companion-bool-'+randomUUID().replaceAll('-',''),baseline});}
 const intent=JSON.parse(readFileSync(join(dir,'scope.json'),'utf8'));assert.equal(intent.baseline,baseline);
 if(mode==='prepare')assert.ok(!existsSync(join(dir,'upload-intent.json')),'existing intent: reconcile, never replay');
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const account=id.Account;assert.match(account,/^[0-9]{12}$/);
 const assume=(kind:string)=>cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name',intent.name,'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_ROLLBACK_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 const template=(extra:string[]=[])=>{const r=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env);return typeof r.TemplateBody==='string'?JSON.parse(r.TemplateBody):r.TemplateBody;};
 const live=template();assert.equal(hash(live),baseline);assert.equal(Object.keys(live.Resources).length,71);
 for(const status of ['RUNNING','PENDING'])assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status,'--profile','adaptive-rho-deploy']).taskArns.length,0);
 const p=read('docs/aws/step14b-finalizer-deployment-proposal.json'),receipt=read('docs/aws/step14b-finalizer-envelope-deployment.json');
 assert.equal(receipt.template_hash,baseline);const scope={campaignId:p.campaign_id,configurationHash:p.configuration_hash,functionArn:receipt.function_arn_template.replace('<ACCOUNT_ID>',account)};
 const fn=cli(['lambda','get-function','--function-name',scope.functionArn,'--profile','adaptive-rho-deploy']).Configuration;assert.equal(fn.State,'Active');assert.equal(fn.Version,'2');assert.equal(fn.CodeSha256,receipt.code_sha256_base64);
 const next=addScientificCompanionV2(live,account,scope),additions=scientificCompanionResourcesV2(account,scope),digest=hash(next);
 for(const [k,v]of Object.entries(live.Resources))assert.deepEqual(next.Resources[k],v);for(const k of Object.keys(live))if(k!=='Resources')assert.deepEqual(next[k],live[k]);
 if(mode==='prepare'){
 const pub=assume('file-publishing-role'),bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 try{const body=Buffer.from(JSON.stringify(next)),key=digest.slice(7)+'.json';assert.ok(body.length<1000000);save('upload-intent.json',{name:intent.name,key,templateHash:digest});
 const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account}));assert.ok(put.VersionId&&put.VersionId!=='null');save('upload.json',{key,version:put.VersionId,templateHash:digest});
 const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(contentHash(await check.Body!.transformToByteArray()),digest);assert.equal(hash(template()),baseline);
 save('create-intent.json',{name:intent.name,templateHash:digest});cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',intent.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId!)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',intent.name,...(state.Parameters?.length?['--parameters',...state.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[])],env);
 console.log(JSON.stringify({submitted:true,name:intent.name,executed:false}));}finally{s3.destroy();}return;
 }
 const r=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',intent.name],env);if(r.Status!=='CREATE_COMPLETE'){console.log(JSON.stringify({status:r.Status,reason:r.StatusReason}));return;}
 assert.equal(r.ExecutionStatus,'AVAILABLE');assert.ok(!r.NextToken);const changes=r.Changes.map((x:any)=>x.ResourceChange);assert.equal(changes.length,3);assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),Object.keys(additions).sort());
 for(const x of changes){assert.equal(x.Action,'Add');assert.equal(x.ResourceType,(additions as any)[x.LogicalResourceId].Type);}assert.equal(hash(template(['--change-set-name',intent.name])),digest);
 const report={name:intent.name,baseline,templateHash:digest,preservedResources:71,changes:changes.map((x:any)=>({id:x.LogicalResourceId,type:x.ResourceType,action:x.Action})),executed:false};if(!existsSync(join(dir,'review.json')))save('review.json',report);console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(e?.stderr?.toString()||e?.message);process.exitCode=1;});
