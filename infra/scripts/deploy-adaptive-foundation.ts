/** User-approved ADAPTIVE-FOUNDATION only. Explicit resumable phases; exactly
 * ten additions, existing resources unchanged. No calls to Lambda, ECS RunTask,
 * Step Functions StartExecution, funding, IAM writes or ECR policy writes.
 * First failed AWS call stops; uncertain mutations never automatically replay. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {S3Client,PutObjectCommand,GetObjectCommand,GetBucketVersioningCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {foundationImagePins,foundationReleaseDirectory,reviewFoundationChangeSet} from '../lib/adaptive-foundation-release.js';
import {patchAdaptiveFoundation,adaptiveGatewayImagePolicy,inspectAdaptiveFoundationReadback} from '../lib/adaptive-foundation-template.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b',foundationReleaseDirectory);
const baselineDir=join(root,'artifacts/step14b/adaptive-baseline-ef890666-29fe-4c5e-ad0e-9c32170411ad');
const mode=process.argv[2],stack='AdaptiveRhoPlatform-dev-ExecutionPlane',controlStack='AdaptiveRhoPlatform-dev-ControlPlane';
let account='',operation='local';const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const scrub=(v:any)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
function save(name:string,v:any){const fd=openSync(join(dir,name+'.json'),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account).replaceAll('ACCOUNT_ID',account));
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources','cloudformation:describe-change-set','cloudformation:create-change-set','cloudformation:execute-change-set','cloudformation:describe-stack-events','ecs:list-tasks','ecs:describe-task-definition','stepfunctions:list-executions','ecr:describe-images','ecr:get-repository-policy','iam:list-attached-role-policies','iam:get-policy','iam:get-policy-version','iam:get-role','iam:list-role-policies','lambda:get-function','lambda:get-function-concurrency','lambda:get-alias','lambda:get-function-url-config','events:describe-rule','events:list-targets-by-rule','stepfunctions:describe-state-machine']);
function cli(args:string[],env?:NodeJS.ProcessEnv){operation=args.slice(0,2).join(':');assert(allowed.has(operation));
 if(operation==='cloudformation:create-change-set')assert.equal(mode,'prepare');if(operation==='cloudformation:execute-change-set')assert.equal(mode,'execute');
 const raw=execFileSync('aws',[...args,...(env?[]:['--profile','adaptive-rho-deploy']),'--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...(env??process.env),AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};}
const images={host:foundationImagePins.host.platform,worker:foundationImagePins.worker.platform};
function template(name:string,env?:NodeJS.ProcessEnv,change?:string){const t=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;}
function assume(kind:string){assert(['deploy-role','file-publishing-role'].includes(kind));return cli(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name','adaptive-foundation-'+mode,'--duration-seconds','900']).Credentials;}
function envFor(c:any){return {...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};}
function idle(){
 for(const s of ['RUNNING','PENDING'])assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',s]).taskArns.length,0,'active ECS tasks');
 let flows=0;const inventory:Record<string,any[]>={};
 for(const name of [stack,controlStack]){const r=cli(['cloudformation','list-stack-resources','--stack-name',name]);assert(!r.NextToken);inventory[name]=r.StackResourceSummaries;
  for(const item of r.StackResourceSummaries.filter((x:any)=>x.ResourceType==='AWS::StepFunctions::StateMachine')){
   assert(item.PhysicalResourceId.startsWith(`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-`));
   assert.equal(cli(['stepfunctions','list-executions','--state-machine-arn',item.PhysicalResourceId,'--status-filter','RUNNING']).executions.length,0,'active workflow');flows++;
  }}assert.equal(flows,7);return inventory;
}
function rightsAndImages(){
 const role=`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,policy=`arn:aws:iam::${account}:policy/AdaptiveRhoAdaptiveFoundationCfnDeployment`;
 assert(cli(['iam','list-attached-role-policies','--role-name',role]).AttachedPolicies.some((x:any)=>x.PolicyArn===policy));
 const current=(arn:string)=>{const meta=cli(['iam','get-policy','--policy-arn',arn]);return cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.Policy.DefaultVersionId]).PolicyVersion.Document;};
 assert.deepEqual(current(policy),load(join(root,'docs/aws/step14b-adaptive-foundation-cfn-additions.json')));
 const inspection=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformAdaptiveBaselineReadOnly`;
 assert(cli(['iam','list-attached-role-policies','--role-name','AdaptiveRhoPlatformDeploymentRole']).AttachedPolicies.some((x:any)=>x.PolicyArn===inspection));
 const doc=current(inspection);for(const s of load(join(root,'docs/aws/step14b-adaptive-foundation-inspection-additions.json')))assert(doc.Statement.some((x:any)=>hash(x)===hash(s)));
 for(const [kind,p]of Object.entries(foundationImagePins)){const receipt=load(join(dir,kind+'-image-verified.json'));assert.equal(receipt.platform,p.platform);assert.equal(receipt.index,p.index);
  const details=cli(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageTag='+p.tag]).imageDetails;assert.equal(details.length,1);assert.equal(details[0].imageDigest,p.index);
 }
 const old=JSON.parse(load(join(root,'artifacts/step14b/adaptive-foundation-rights-7e14041a-1732-4361-83c1-fda807e6d270/repository-policy.json')).policyText);
 assert.deepEqual(JSON.parse(cli(['ecr','get-repository-policy','--repository-name','adaptive-rho-dev-workers']).policyText),adaptiveGatewayImagePolicy(old,hash(old),account));
}
async function main(){
 assert.equal(process.argv.length,3);assert(['prepare','review','execute','status','verify'].includes(mode));assert(existsSync(dir));
 assert.equal(contentHash(readFileSync(join(root,'infra/lib/adaptive-foundation-template.ts'))),'sha256:959f910e0c58c4bddc9c39f55cabefbb68380a2416efa0b15a49bf913ee1237d','frozen builder changed');
 const id=cli(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const env=envFor(assume('deploy-role'));const state=()=>cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
 const controlBase=load(join(baselineDir,'ControlPlane-template.json'));
 assert.deepEqual(template(controlStack,env),controlBase,'control template changed');
 if(mode==='prepare'){
  assert(!existsSync(join(dir,'scope.json')),'existing prepared scope: reconcile, never create a duplicate');
  rightsAndImages();const inventory=idle(),s=state();assert.equal(s.StackStatus,'UPDATE_COMPLETE');
  assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  assert.equal(cli(['cloudformation','describe-stacks','--stack-name',controlStack],env).Stacks[0].StackStatus,'UPDATE_COMPLETE');
  const before=template(stack,env);assert.deepEqual(before,load(join(baselineDir,'ExecutionPlane-template.json')));
  const patched=patchAdaptiveFoundation(before,hash(before),account,images),target=patched.template;
  const normalized=JSON.parse(JSON.stringify(target).replaceAll(account,'000000000000'));
  assert.equal(hash(normalized),'sha256:31ad6db597d76f4371fad80c764fd239dccceea399ffe9dfcdd2009a0834faf6','target deviates from user-approved preview');
  const name='step14b-adaptive-foundation-'+randomUUID().replaceAll('-',''),body=Buffer.from(JSON.stringify(target)),key=`adaptive-foundation/${hash(target).slice(7)}-${randomUUID()}.json`;
  assert(body.length<1e6);const scope={at:new Date().toISOString(),name,baselineHash:hash(before),templateHash:hash(target),key,resourcesBefore:107,resourcesAfter:117,added:patched.added};
  assert.equal(Object.keys(before.Resources).length,107);assert.equal(Object.keys(target.Resources).length,117);
  save('scope',scope);save('template.redacted',target);save('before-inventory',inventory);
  const credentials=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:credentials.AccessKeyId,secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken}});
  const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;
  try{
   operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
   save('template-upload-intent',{at:new Date().toISOString(),key,sha256:scope.templateHash,bytes:body.length});operation='s3:PutObject';
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(scope.templateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');
   save('template-upload-ack',{at:new Date().toISOString(),key,version:put.VersionId});operation='s3:GetObjectVersion';
   const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(get.VersionId,put.VersionId);assert.equal(get.ContentLength,body.length);assert.equal(contentHash(await get.Body!.transformToByteArray()),scope.templateHash);
   save('template-upload-verified',{key,version:put.VersionId,sha256:scope.templateHash});assert.equal(hash(template(stack,env)),scope.baselineHash);
   save('create-intent',{at:new Date().toISOString(),name,templateHash:scope.templateHash});
   const created=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)]:[])],env);
   save('create-ack',created);console.log(scrub({name,created:true,executed:false}));
  }finally{s3.destroy();}return;
 }
 const scope=load(join(dir,'scope.json')),target=load(join(dir,'template.redacted.json'));assert.equal(hash(target),scope.templateHash);
 const review=()=>{const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name],env);save('change-set-description-'+randomUUID(),cs);
  if(['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(cs.Status)){console.log(JSON.stringify({status:cs.Status}));return null;}
  const changes=reviewFoundationChangeSet(cs,target);assert.equal(hash(template(stack,env,scope.name)),scope.templateHash);
  assert.equal(cs.StackName,stack);assert.equal(cs.ChangeSetName,scope.name);return changes;};
 if(mode==='review'){const changes=review();if(changes){save('review-'+randomUUID(),{at:new Date().toISOString(),name:scope.name,changes});console.log(JSON.stringify({reviewPassed:true,changes}));}return;}
 if(mode==='execute'){
  assert(!existsSync(join(dir,'execute-intent.json')),'uncertain execute: read-only reconciliation only');rightsAndImages();const s=state();assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template(stack,env)),scope.baselineHash);
  assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);assert(review());idle();
  assert.equal(cli(['cloudformation','describe-stacks','--stack-name',controlStack],env).Stacks[0].StackStatus,'UPDATE_COMPLETE');
  save('execute-intent',{at:new Date().toISOString(),name:scope.name,templateHash:scope.templateHash});
  cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',scope.name,'--client-request-token',scope.name],env);
  save('execute-ack',{at:new Date().toISOString(),name:scope.name,accepted:true});console.log(JSON.stringify({accepted:true,name:scope.name,invoked:false}));return;
 }
 const intent=load(join(dir,'execute-intent.json')),s=state(),events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;
 const relevant=events.filter((e:any)=>e.ClientRequestToken===scope.name||Date.parse(e.Timestamp)>=Date.parse(intent.at));save('events-'+randomUUID(),relevant);
 const failed=relevant.filter((e:any)=>/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??''));
 assert.equal(failed.length,0,'CloudFormation failure: '+JSON.stringify(failed.map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}))));
 console.log(JSON.stringify({stack,status:s.StackStatus}));if(mode==='status')return;assert.equal(s.StackStatus,'UPDATE_COMPLETE');
 assert.equal(hash(template(stack,env)),scope.templateHash);const inventory=idle(),previous=load(join(dir,'before-inventory.json'));
 assert.equal(inventory[stack].length,117);assert.equal(inventory[controlStack].length,97);
 for(const name of [stack,controlStack])for(const old of previous[name])assert.equal(inventory[name].find((x:any)=>x.LogicalResourceId===old.LogicalResourceId)?.PhysicalResourceId,old.PhysicalResourceId,'existing identity changed');
 const fn='adaptive-rho-dev-adaptive-gateway',alias=cli(['lambda','get-alias','--function-name',fn,'--name','worker-ingress']);
 const getFunction=(qualifier?:string)=>cli(['lambda','get-function','--function-name',fn,...(qualifier?['--qualifier',qualifier]:[]),'--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']);
 const role=cli(['iam','get-role','--role-name','adaptive-rho-dev-adaptive-worker']).Role;
 const taskArn=inventory[stack].find((x:any)=>x.LogicalResourceId==='AdaptiveWorkerTask').PhysicalResourceId;
 const snapshot={gateway:getFunction(),version:getFunction(alias.FunctionVersion),concurrency:cli(['lambda','get-function-concurrency','--function-name',fn]),alias,
  url:cli(['lambda','get-function-url-config','--function-name',fn,'--qualifier','worker-ingress']),workerRole:role,
  workerInlinePolicies:cli(['iam','list-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).PolicyNames,
  workerAttachedPolicies:cli(['iam','list-attached-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).AttachedPolicies,
  task:cli(['ecs','describe-task-definition','--task-definition',taskArn]).taskDefinition};save('readback-'+randomUUID(),snapshot);
 const readback=inspectAdaptiveFoundationReadback(account,images,snapshot);
 assert.equal(inventory[stack].find((x:any)=>x.LogicalResourceId==='AdaptiveGatewayFoundationVersion').PhysicalResourceId,snapshot.version.Configuration.FunctionArn);
 const targets=cli(['events','list-targets-by-rule','--rule','adaptive-rho-dev-execution-watchdog-tick']);assert.deepEqual(targets,load(join(baselineDir,'watchdog-targets.json')));
 const rule=cli(['events','describe-rule','--name','adaptive-rho-dev-execution-watchdog-tick']);assert.deepEqual(rule,load(join(baselineDir,'watchdog-rule.json')));
 const parentBefore=load(join(baselineDir,'ScientificV2Workflow80641A01-live.json'));const parent=cli(['stepfunctions','describe-state-machine','--state-machine-arn',parentBefore.stateMachineArn]);
 assert.equal(parent.definition,parentBefore.definition);assert.equal(parent.roleArn,parentBefore.roleArn);
 save('verified',{at:new Date().toISOString(),scope,readback,allExistingResourceIdsPreserved:true,watchdogUnchanged:true,parentUnchanged:true,inspectedTasksAndWorkflowsIdle:true,invoked:false});
 console.log(scrub({verified:true,readback,existingResourcesPreserved:true,invoked:false}));
}
main().catch((e:any)=>{const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};if(existsSync(dir))save('STOPPED-'+mode+'-'+randomUUID(),failure);console.error(scrub(failure));process.exitCode=1;});
