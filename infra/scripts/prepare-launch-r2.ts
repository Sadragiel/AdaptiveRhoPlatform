/** Approved R2 preview ONLY. Never executes change sets or invokes workloads.
 * Sequential, one attempt, insert-only receipts; uncertain writes require reconciliation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {refreshLaunchExecutionV2,refreshLaunchControlV2} from '../lib/scientific-launch-refresh-v2.js';
import {reviewScientificBudgetCompositionV2} from '../lib/scientific-budget-composition-v2.js';
const root=resolve(__dirname,'../..'),[mode,account,input]=process.argv.slice(2);
assert.equal(process.argv.length,5);assert.match(account,/^[0-9]{12}$/);
assert(['local','prepare-execution','prepare-control','review-execution','review-control'].includes(mode));
const hashes:any={ExecutionPlane:'sha256:e4fce96ddf40eea52da3f55e46e54e1e2d93d22433832baf95226fda6356e9f4',ControlPlane:'sha256:b02b67a0a47686897cec60558526c65248a816f26020db546f0cacbc5a7b1810'};
const base=join(root,'artifacts/step14b/launch-b1-edfd6de3-61a9-4ce8-9cce-96f822fb6e9e');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
let directory='',operation='local';
const save=(name:string,v:any)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const output=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return output.trim()?JSON.parse(output):{};}
const deploy=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function local(){
 const inventory=resolve(root,input);assert(inventory.startsWith(join(root,'artifacts/step14b/launch-r1-inventory-')));
 const complete=read(join(inventory,'complete.json'));assert(complete.readOnly);assert(Date.now()-Date.parse(complete.completedAt)<1800000);
 const execution=read(join(inventory,'ExecutionPlane-template.redacted.json')),control=read(join(inventory,'ControlPlane-template.redacted.json'));
 assert.equal(hash(execution),hashes.ExecutionPlane);assert.equal(hash(control),hashes.ControlPlane);
 const policies=read(join(inventory,'cdk-hnb659fds-cfn-exec-role-ACCOUNT-us-east-1-policies.json'));
 const cfPolicy=policies.policies.find((x:any)=>x.metadata?.Policy?.PolicyName==='AdaptiveRhoLaunchCfnDeployment');assert(cfPolicy);
 const document=cfPolicy.version.PolicyVersion.Document;
 for(const addition of read(join(root,'docs/aws/step14b-r1-cfn-read-additions.json')))assert(document.Statement.some((s:any)=>hash(s)===hash(addition)),'R1 exact CF grants absent');
 for(const p of Object.keys(hashes))assert.equal(read(join(inventory,p+'-summary.redacted.json')).status,'UPDATE_COMPLETE');
 for(const s of ['RUNNING','PENDING'])assert.equal(read(join(inventory,'tasks-'+s+'.json')).taskArns.length,0);
 const bytes=Buffer.from(readFileSync(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
 assert.equal(contentHash(bytes),'sha256:1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d');
 const plan=JSON.parse(bytes.toString()),candidate=read(join(base,'candidate-budget.redacted.json')),now=Math.floor(Date.now()/1000);
 const grant={...candidate.grant,deadline:now+72000,controllerArn:candidate.grant.controllerArn.replace(/:1$/,':2'),workflowArn:candidate.grant.workflowArn.replace(/:1$/,':2')};
 const oldPins=JSON.parse(execution.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS),pins={...oldPins,dispatcherArn:oldPins.dispatcherArn.replace(/:2$/,':3')};
 const receipt=read(join(root,'docs/aws/step14b-launch-r1-publication.json'));
 const code=(kind:string)=>{const r=receipt.objects.find((x:any)=>x.kind===kind);assert(r.verifiedByVersionRead);return {bucket:receipt.bucket_template,key:r.key,versionId:r.version_id,sha256Base64:r.checksum_sha256_base64};};
 const e=refreshLaunchExecutionV2(execution,hash(execution),grant,plan,pins,code('controller'),code('launching-dispatcher'),now),c=refreshLaunchControlV2(control,hash(control),oldPins.dispatcherArn,pins.dispatcherArn);
 const reviews:any={};
 for(const [plane,before,result]of [['ExecutionPlane',execution,e],['ControlPlane',control,c]] as any[]){
  const after=result.template;assert.deepEqual(Object.keys(after.Resources).sort(),[...Object.keys(before.Resources),...result.added].sort());
  for(const id of Object.keys(before.Resources))if(!result.modified.includes(id))assert.deepEqual(after.Resources[id],before.Resources[id]);
  for(const k of Object.keys(before))if(k!=='Resources')assert.deepEqual(after[k],before[k]);
  reviews[plane]={baselineHash:hashes[plane],templateHash:hash(after),added:result.added,modified:result.modified,implicitRetainedReplacement:result.implicitRetainedReplacement??[],name:`step14b-r2-${plane==='ExecutionPlane'?'execution':'control'}-${randomUUID().replaceAll('-','')}`};
 }
 const budget=reviewScientificBudgetCompositionV2({...candidate,launch:grant,now,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000});assert.equal(budget.campaignReservedMicroUsd,973440);
 directory=join(root,'artifacts/step14b/launch-r2-'+randomUUID());mkdirSync(directory);
 save('ExecutionPlane.redacted.json',e.template);save('ControlPlane.redacted.json',c.template);
 save('candidate-budget.redacted.json',{...candidate,grant,budget});
 save('scope.json',{createdAt:new Date(now*1000).toISOString(),deadline:grant.deadline,deadlineUtc:new Date(grant.deadline*1000).toISOString(),inventory:relative(root,inventory),reviews,previewOnly:true,financialReviewComplete:false,executed:false,funded:false});
 console.log(scrub({directory:relative(root,directory),reviews,deadlineUtc:new Date(grant.deadline*1000).toISOString(),previewOnly:true}));
}
async function remote(){
 directory=resolve(root,input);assert(directory.startsWith(join(root,'artifacts/step14b/launch-r2-')));
 const scope=read(join(directory,'scope.json'));assert(scope.previewOnly);assert(scope.deadline>Math.floor(Date.now()/1000)+7200);
 const plane=mode.endsWith('execution')?'ExecutionPlane':'ControlPlane',r=scope.reviews[plane],stack=`AdaptiveRhoPlatform-dev-${plane}`,target=read(join(directory,plane+'.redacted.json'));
 assert.equal(hash(target),r.templateHash);assert.equal(r.baselineHash,hashes[plane]);assert(r.name.startsWith('step14b-r2-'));
 const identity=deploy(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const assume=(kind:string)=>deploy(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name',r.name.slice(0,64),'--duration-seconds','900']).Credentials;
 const creds=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:creds.AccessKeyId,AWS_SECRET_ACCESS_KEY:creds.SecretAccessKey,AWS_SESSION_TOKEN:creds.SessionToken};
 const template=(name:string,change?:string)=>{const t=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;};
 for(const p of Object.keys(hashes))assert.equal(hash(template(`AdaptiveRhoPlatform-dev-${p}`)),hashes[p]);
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 if(mode.startsWith('review')){
  const got=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',r.name],env);save(plane+'-description-'+randomUUID()+'.json',got);
  if(got.Status!=='CREATE_COMPLETE'){console.log(scrub({name:r.name,status:got.Status,reason:got.StatusReason}));assert(got.Status!=='FAILED');return;}
  assert.equal(got.ExecutionStatus,'AVAILABLE');assert(!got.NextToken);const changes=got.Changes.map((x:any)=>x.ResourceChange);
  assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),[...r.added,...r.modified,...r.implicitRetainedReplacement].sort());
  for(const change of changes){assert.equal(change.ResourceType,target.Resources[change.LogicalResourceId].Type);assert.equal(change.Action,r.added.includes(change.LogicalResourceId)?'Add':'Modify');
   if(r.implicitRetainedReplacement.includes(change.LogicalResourceId)){assert(['True','Conditional'].includes(change.Replacement));assert.equal(target.Resources[change.LogicalResourceId].UpdateReplacePolicy,'Retain');}
   else if(change.Action==='Modify')assert.equal(change.Replacement,'False');
  }
  assert.equal(hash(template(stack,r.name)),r.templateHash);
  const result={checkedAt:new Date().toISOString(),stack,name:r.name,status:got.Status,executionStatus:got.ExecutionStatus,changes,templateHash:r.templateHash,executed:false};save(plane+'-review-'+randomUUID()+'.json',result);console.log(scrub(result));return;
 }
 assert(!existsSync(join(directory,plane+'-upload-intent.json')),'existing intent: reconcile, never replay');
 for(const s of ['RUNNING','PENDING'])assert.equal(deploy(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',s]).taskArns.length,0);
 const inventory=resolve(root,scope.inventory);
 for(const p of Object.keys(hashes))for(const resource of read(join(inventory,p+'-resources.redacted.json')).filter((x:any)=>x.ResourceType==='AWS::StepFunctions::StateMachine'))assert.equal(deploy(['stepfunctions','list-executions','--state-machine-arn',resource.PhysicalResourceId,'--status-filter','RUNNING']).executions.length,0);
 const pub=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,body=Buffer.from(JSON.stringify(target)),key=r.templateHash.slice(7)+'.json';assert(body.length<1000000);
 try{
  for(const item of read(join(root,'docs/aws/step14b-launch-r1-publication.json')).objects){
   operation='s3:GetObjectVersion R1 ZIP';const object=await s3.send(new GetObjectCommand({Bucket:bucket,Key:item.key,VersionId:item.version_id,ExpectedBucketOwner:account}));
   assert.equal(object.VersionId,item.version_id);assert.equal(object.ContentLength,item.bytes);assert.equal(contentHash(await object.Body!.transformToByteArray()),'sha256:'+item.sha256);
  }
  save(plane+'-upload-intent.json',{key,templateHash:r.templateHash,bytes:body.length});operation='s3:PutObject template';
  const uploaded=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(r.templateHash.slice(7),'hex').toString('base64')}));assert(uploaded.VersionId&&uploaded.VersionId!=='null');
  save(plane+'-uploaded.json',{key,version:uploaded.VersionId,templateHash:r.templateHash});operation='s3:GetObjectVersion template';
  const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:uploaded.VersionId,ExpectedBucketOwner:account}));assert.equal(check.VersionId,uploaded.VersionId);assert.equal(check.ContentLength,body.length);assert.equal(contentHash(await check.Body!.transformToByteArray()),r.templateHash);
  save(plane+'-verified.json',{key,version:uploaded.VersionId,sha256:r.templateHash});assert.equal(hash(template(stack)),r.baselineHash);
  save(plane+'-create-intent.json',{name:r.name,templateHash:r.templateHash});
  const created=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',r.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(uploaded.VersionId)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',r.name,...(state.Parameters?.length?['--parameters',...state.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)]:[])],env);
  save(plane+'-created.json',created);console.log(scrub({name:r.name,submitted:true,executed:false}));
 }finally{s3.destroy();}
}
(async()=>{if(mode==='local')local();else await remote();})().catch(e=>{const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true};if(directory&&existsSync(directory))save('STOPPED-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;});
