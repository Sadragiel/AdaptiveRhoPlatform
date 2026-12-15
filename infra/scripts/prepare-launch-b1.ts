/** Approved B1 only: local render, immutable template upload and CFN previews.
 * NO ExecuteChangeSet, IAM edits, funding or runtime calls. Any error stops.
 * Receipts fence uncertain writes; preparation is never automatically retried. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {patchLaunchExecutionTemplateV2} from '../lib/scientific-launch-template-v2.js';
import type {LaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {reviewScientificBudgetCompositionV2} from '../lib/scientific-budget-composition-v2.js';
import type {CampaignEnvelopeV2} from '../lib/scientific-campaign-v2.js';
const root=resolve(__dirname,'../..'),[mode,account,provided]=process.argv.slice(2);
assert.match(account,/^[0-9]{12}$/);assert(['local','prepare-execution','prepare-control','review-execution','review-control'].includes(mode));
const inventory=join(root,'artifacts/step14b/launch-group-a-inventory-43bdbe67-1e59-4d7f-8203-d890e91125e6');
const hashes:any={ExecutionPlane:'sha256:3de3120cad827519220d479fa1f539f9e37156352ebcee2968fb21af40af1e14',ControlPlane:'sha256:c74f137030e02593ff6d70e820240abdfcf3846b827e33773bc757c546b026c2'};
let dir='',operation='local';
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(dir,name),scrub(v),{flag:'wx'});
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
const deploy=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function local(){
 assert.equal(process.argv.length,4);assert(existsSync(join(inventory,'complete.json')));
 const baseline=read(join(inventory,'ExecutionPlane-template.redacted.json')),controlBase=read(join(inventory,'ControlPlane-template.redacted.json'));
 assert.equal(hash(baseline),hashes.ExecutionPlane);assert.equal(hash(controlBase),hashes.ControlPlane);
 const bytes=Buffer.from(readFileSync(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
 assert.equal(contentHash(bytes),'sha256:1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d');const plan=parseLaunchPlanV2(bytes);
 const pins=JSON.parse(baseline.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS);pins.dispatcherArn=pins.dispatcherArn.replace(/:1$/,':2');
 const observer=pins.observer.observerPlan,now=Math.floor(Date.now()/1000),deadline=now+72*3600;assert(deadline<observer.rateValidUntil);
 const grant:LaunchAdmissionV2={campaignId:plan.campaignId,configurationHash:plan.configurationHash,controllerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:1`,workflowArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`,plan:{key:`scientific-v2/launch-plans/${plan.campaignId}/${contentHash(bytes).slice(7)}.json`,version:'Rd8i5X5NRC3Sb5Uk9U3lh1bJmoEwvEZl',sha256:contentHash(bytes),bytes:bytes.length},deadline,rateExpiry:observer.rateValidUntil,rateId:observer.rateId,microUsdPerGiBSecond:observer.microUsdPerGiBSecond,microUsdPerRequest:observer.microUsdPerRequest,microUsdPerTransition:observer.microUsdPerTransition,otherServicesMicroUsd:450000,observerPlan:observer};
 const envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,overheadMicroUsd:900000,maximumMicroUsd:1000000,stages:Object.fromEntries(Object.entries(plan.stages).map(([s,v])=>[s,{imageDigest:v.imageDigest,taskDeadlineSeconds:v.workerSeconds}])) as CampaignEnvelopeV2['stages']};
 const validatorConfig=read(join(inventory,'validator-function.redacted.json')).Configuration,finalizerConfig=read(join(inventory,'finalizer-function.redacted.json')).Configuration;
 assert.equal(validatorConfig.Timeout,60);assert.equal(validatorConfig.MemorySize,2048);assert.equal(finalizerConfig.Timeout,120);assert.equal(finalizerConfig.MemorySize,512);
 const rates={id:observer.rateId,validUntilEpochSeconds:observer.rateValidUntil,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2};
 const validator={functionArn:pins.observer.pin.functionArn,codeHash:pins.observer.pin.codeHash,scopeHash:pins.observer.scopeHash,memoryMiB:2048 as const,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:observer.rateId,rateValidUntil:observer.rateValidUntil,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:850000,finalizer:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:2`,memoryMiB:512 as const,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12 as const,workerWindowSeconds:510,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}};
 const budget=reviewScientificBudgetCompositionV2({envelope,rates,now,validator,launch:grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000});assert.equal(budget.campaignReservedMicroUsd,973440);
 const receipt=read(join(root,'docs/aws/step14b-launch-zip-publication.json'));
 const code=(kind:string)=>{const x=receipt.objects.find((v:any)=>v.kind===kind);assert(x.verified_by_exact_version_read);return {bucket:receipt.bucket_template,key:x.key,versionId:x.version_id,sha256Base64:x.checksum_sha256_base64};};
 const execution=patchLaunchExecutionTemplateV2(baseline,hashes.ExecutionPlane,grant,plan,pins,code('controller'),code('launching-dispatcher'));
 const control=read(join(root,'artifacts/step14b/launch-control-template-2057c17f-f243-418b-b0ca-fe3389006829/control.NOT-APPROVED.redacted.json'));
 assert.equal(hash(control),'sha256:b02b67a0a47686897cec60558526c65248a816f26020db546f0cacbc5a7b1810');
 const controlModified=['ScientificV2Workflow80641A01','ScientificV2RoleDefaultPolicy9858D04E'];
 const reviews:any={};
 for(const [plane,base,next,added,modified]of [['ExecutionPlane',baseline,execution.template,execution.added,execution.modified],['ControlPlane',controlBase,control,[],controlModified]] as any[]){
  assert.deepEqual(Object.keys(next.Resources).sort(),[...Object.keys(base.Resources),...added].sort());
  for(const k of Object.keys(base.Resources))if(!modified.includes(k))assert.deepEqual(next.Resources[k],base.Resources[k]);
  for(const k of Object.keys(base))if(k!=='Resources')assert.deepEqual(next[k],base[k]);
  reviews[plane]={baselineHash:hashes[plane],templateHash:hash(next),added,modified,unchanged:Object.keys(base.Resources).length-modified.length,name:`step14b-launch-${plane==='ExecutionPlane'?'execution':'control'}-${randomUUID().replaceAll('-','')}`};
 }
 assert.equal(execution.added.length,10);
 const env=execution.template.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables;
 const envBytes=Object.entries(env).reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v as string),0);assert(envBytes<=4096);
 const policySizes=['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'].map(id=>JSON.stringify(execution.template.Resources[id].Properties.PolicyDocument).length);assert(policySizes.every(n=>n<=6144));
 dir=join(root,'artifacts/step14b/launch-b1-'+randomUUID());mkdirSync(dir);
 save('ExecutionPlane.redacted.json',execution.template);save('ControlPlane.redacted.json',control);
 save('candidate-budget.redacted.json',{envelope,rates,validator,grant,budget});
 save('scope.json',{createdAt:new Date(now*1000).toISOString(),deadline,deadlineUtc:new Date(deadline*1000).toISOString(),reviews,envBytes,policySizes,executed:false,funded:false});
 console.log(scrub({directory:relative(root,dir),reviews,deadlineUtc:new Date(deadline*1000).toISOString(),envBytes,policySizes,budget}));
}
async function remote(){
 assert.equal(process.argv.length,5);dir=resolve(root,provided);assert(dir.startsWith(join(root,'artifacts/step14b/launch-b1-')));assert(existsSync(join(dir,'scope.json')));
 const scope=read(join(dir,'scope.json'));assert(scope.deadline>Math.floor(Date.now()/1000),'candidate window expired');
 const plane=mode.endsWith('execution')?'ExecutionPlane':'ControlPlane',r=scope.reviews[plane],stack=`AdaptiveRhoPlatform-dev-${plane}`;
 const target=read(join(dir,plane+'.redacted.json'));assert.equal(hash(target),r.templateHash);assert.equal(r.baselineHash,hashes[plane]);
 const id=deploy(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const assume=(kind:string)=>deploy(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name',r.name.slice(0,64),'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const liveTemplate=(name:string,change?:string)=>{const x=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof x==='string'?JSON.parse(x):x;};
 for(const p of Object.keys(hashes))assert.equal(hash(liveTemplate(`AdaptiveRhoPlatform-dev-${p}`)),hashes[p]);
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 if(mode.startsWith('review')){
  const got=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',r.name],env);
  if(got.Status!=='CREATE_COMPLETE'){console.log(scrub({name:r.name,status:got.Status,reason:got.StatusReason,executed:false}));assert(got.Status!=='FAILED','change set failed');return;}
  assert.equal(got.ExecutionStatus,'AVAILABLE');assert(!got.NextToken);
  const changes=got.Changes.map((v:any)=>v.ResourceChange);assert.deepEqual(changes.map((v:any)=>v.LogicalResourceId).sort(),[...r.added,...r.modified].sort());
  for(const x of changes){assert.equal(x.ResourceType,target.Resources[x.LogicalResourceId].Type);assert.equal(x.Action,r.added.includes(x.LogicalResourceId)?'Add':'Modify');if(x.Action==='Modify')assert.equal(x.Replacement,'False');}
  assert.equal(hash(liveTemplate(stack,r.name)),r.templateHash);
  const result={checkedAt:new Date().toISOString(),name:r.name,stack,status:got.Status,executionStatus:got.ExecutionStatus,changes,templateHash:r.templateHash,baselineHash:r.baselineHash,executed:false};
  save(plane+'-review-'+randomUUID()+'.json',result);console.log(scrub(result));return;
 }
 assert(!existsSync(join(dir,plane+'-upload-intent.json')),'existing intent: reconcile, do not replay');
 for(const status of ['RUNNING','PENDING'])assert.equal(deploy(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns.length,0);
 const pub=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
 const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,body=Buffer.from(JSON.stringify(target)),key=r.templateHash.slice(7)+'.json';assert(body.length<1000000);
 try{
  if(plane==='ExecutionPlane')for(const logical of ['ScientificV2ControllerFunction','ScientificV2DispatcherFunction']){
   const code=target.Resources[logical].Properties.Code;
   const version=logical==='ScientificV2ControllerFunction'?'ScientificV2ControllerVersion':'ScientificV2LaunchingDispatcherVersion';
   operation='s3:GetObjectVersion published ZIP';
   const archive=await s3.send(new GetObjectCommand({Bucket:code.S3Bucket,Key:code.S3Key,VersionId:code.S3ObjectVersion,ExpectedBucketOwner:account}));
   assert.equal(archive.VersionId,code.S3ObjectVersion);assert(archive.ContentLength&&archive.ContentLength<1000000);
   assert.equal(contentHash(await archive.Body!.transformToByteArray()),'sha256:'+Buffer.from(target.Resources[version].Properties.CodeSha256,'base64').toString('hex'));
  }
  save(plane+'-upload-intent.json',{key,templateHash:r.templateHash,bytes:body.length});operation='s3:PutObject template';
  const result=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(r.templateHash.slice(7),'hex').toString('base64')}));assert(result.VersionId&&result.VersionId!=='null');
  save(plane+'-uploaded.json',{key,version:result.VersionId,templateHash:r.templateHash});operation='s3:GetObjectVersion template';
  const check=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:result.VersionId,ExpectedBucketOwner:account}));assert.equal(check.VersionId,result.VersionId);assert.equal(check.ContentLength,body.length);assert.equal(contentHash(await check.Body!.transformToByteArray()),r.templateHash);
  save(plane+'-verified.json',{key,version:result.VersionId,sha256:r.templateHash,verifiedAt:new Date().toISOString()});
  assert.equal(hash(liveTemplate(stack)),r.baselineHash);save(plane+'-create-intent.json',{name:r.name,templateHash:r.templateHash});
  const created=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',r.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(result.VersionId)}`,'--role-arn',state.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',r.name,...(state.Parameters?.length?['--parameters',...state.Parameters.map((v:any)=>`ParameterKey=${v.ParameterKey},UsePreviousValue=true`)]:[])],env);
  save(plane+'-created.json',created);console.log(scrub({name:r.name,submitted:true,executed:false}));
 }finally{s3.destroy();}
}
(async()=>{if(mode==='local')local();else await remote();})().catch(e=>{const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true};if(dir&&existsSync(dir))save('STOPPED-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;});
