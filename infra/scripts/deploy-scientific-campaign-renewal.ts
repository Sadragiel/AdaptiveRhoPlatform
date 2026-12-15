/** CAMPAIGN-RENEWAL-DEPLOY only. No workload/funding APIs or direct IAM writes.
 * Every remote write has a durable intent; ambiguous attempts are never replayed. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,openSync,writeSync,fsyncSync,closeSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {renewScientificCampaignTemplatesV2} from '../lib/scientific-campaign-renewal-templates-v2.js';
import {proposeScientificRegistrationWindowV2,reviewScientificRegistrationWindowV2} from '../lib/scientific-registration-window-v2.js';
import {priceLaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {reviewRenewalChangeSet} from '../lib/scientific-renewal-change-review.js';
import {renewalTaskIds,retainRenewalTasks,reviewRetainedRenewalChanges,taskRuntimeConfiguration,resolveRenewalValue} from '../lib/scientific-task-retention-v2.js';
import {scientificVersionStartEdgesV2,scientificVersionStartStatementV2} from '../lib/scientific-start-policy-v2.js';
const [requestedMode,account,plane,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);
const repair=requestedMode.startsWith('observer-repair-'),recovery=requestedMode.startsWith('recovery-'),mode=repair?requestedMode.slice('observer-repair-'.length):recovery?requestedMode.slice(9):requestedMode;
assert(['retain','prepare','review','execute','status','verify',...(recovery?['initialize']:[]),...(repair?['compose']:[])].includes(mode));assert(!((recovery||repair)&&mode==='retain'));
if(!['retain','initialize','compose'].includes(mode))assert(['ExecutionPlane','ControlPlane'].includes(plane));else assert.equal(plane,undefined);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/'+(repair?'observer-repair-74484543a86f468d9a9264ac4884a266':'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56')),out=join(dir,repair?'deployment':recovery?'deployment-recovery':'deployment-retention');
mkdirSync(out,{recursive:true});assert(existsSync(join(dir,'APPROVAL.md')));
if(!repair)assert(existsSync(join(dir,'TASK_RETENTION_APPROVAL.md')));
if(recovery)assert(existsSync(join(dir,'ROLLBACK_RECOVERY_APPROVAL.md')));
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function save(name:string,v:any){const fd=openSync(join(out,name),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
function latest(directory:string,prefix:string){const rows=readdirSync(directory).filter(n=>n.startsWith(prefix)&&n.endsWith('.json')).map(n=>({n,v:load(join(directory,n))}));assert(rows.length,'missing evidence '+prefix);rows.sort((a,b)=>Date.parse(b.v.completedAt??b.v.at)-Date.parse(a.v.completedAt??a.v.at));return rows[0];}
function fresh(v:any,minutes=30){assert(Date.now()-Date.parse(v.completedAt??v.at)<minutes*60000,'stale evidence');}
const baselinePaths:any={ExecutionPlane:'artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157/ExecutionPlane.redacted.json',ControlPlane:'artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/ControlPlane.redacted.json'};
const baselineHashes:any={ExecutionPlane:'sha256:cc398dcfb74f15b8721d9cbfa1e0f794a7028e092c346e16e7b466cbfc1d870e',ControlPlane:'sha256:6022bf9663dd503720784bd1433a0d21f917d13fd3fc73c2a4a373579f07df9d'};
if(repair){const m=load(join(dir,'manifest.json'));for(const p of ['ExecutionPlane','ControlPlane']){baselinePaths[p]='artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/'+m.baseline[p].path;baselineHashes[p]=m.baseline[p].sha256;}}
const bases:any=Object.fromEntries(Object.entries(baselinePaths).map(([p,path])=>[p,load(join(root,path as string))]));
for(const p of Object.keys(bases))assert.equal(hash(bases[p]),baselineHashes[p]);
const manifest=load(join(dir,'manifest.json')),stack=(p:string)=>'AdaptiveRhoPlatform-dev-'+p;
let operation='local';
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const s=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return s.trim()?JSON.parse(s):{};}
const op=(a:string[])=>cli([...a,'--profile','adaptive-rho-deploy']);
function assume(kind:string){const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name','scientific-campaign-renewal','--duration-seconds','900']).Credentials;return {env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};}
function template(p:string,env:any,change?:string){const t=cli(['cloudformation','get-template','--stack-name',stack(p),'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;}
function idle(){
 for(const s of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',s]).taskArns,[]);
 for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion'])assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 const get=(pk:string,sk:string)=>op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item;
 assert.equal(get('EXECUTION_GLOBAL','CAPACITY')?.active?.N,'0');
 for(const prefix of ['SCIENTIFIC_CAMPAIGN','ADMISSION'])assert.equal(get(prefix+'#'+manifest.campaign,'STATE'),undefined,'new campaign already used');
 const old=get('SCIENTIFIC_CAMPAIGN#'+manifest.oldCampaign,'STATE');assert.equal(contentHash(Buffer.from(old.canonical.S)),old.digest.S);const value=JSON.parse(old.canonical.S);assert.equal(value.state.cancelled,true);assert.equal(value.state.reservedMicroUsd,973440);
}
function cfnPolicyGate(){
 const role=`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,arn=`arn:aws:iam::${account}:policy/AdaptiveRhoCampaignRenewalCfnDeployment`;
 const attached=op(['iam','list-attached-role-policies','--role-name',role]);assert(attached.AttachedPolicies.some((p:any)=>p.PolicyArn===arn));
 const m=op(['iam','get-policy','--policy-arn',arn]),v=op(['iam','get-policy-version','--policy-arn',arn,'--version-id',m.Policy.DefaultVersionId]);
 assert.deepEqual(v.PolicyVersion.Document,load(join(root,'docs/aws/step14b-campaign-renewal-cfn-policy.json')),'CFN permission gate drift');
 save('cfn-permission-check-'+randomUUID()+'.json',{at:new Date().toISOString(),metadata:m,version:v});
}
function historicalComposeNotInvoked(){
 assert(repair,'old one-shot composition is not replayable');
 assert(!existsSync(join(out,'scope.json')),'deadline/template already frozen; do not regenerate');
 const inventory=latest(dir,'preflight-baseline-complete-'),tasks=latest(dir,'preflight-tasks-complete-');fresh(inventory.v);fresh(tasks.v);
 assert(inventory.v.complete&&tasks.v.complete);assert.equal(inventory.v.checks.filter((c:any)=>/^ScientificV2.*Role$/.test(c.label)).length,13);assert.equal(tasks.v.tasks.length,6);
 const publication=latest(join(dir,'publication'),'complete-');fresh(publication.v);const image=load(join(dir,'image-publication-verified.json'));assert(image.verifiedByEcrReadback);
 const code=(kind:string)=>{const r=load(join(dir,`publication/${kind}-verified.json`));assert(r.verifiedByExactVersionRead);return {bucket:r.bucket,key:r.key,versionId:r.version_id,sha256Base64:Buffer.from(r.sha256.slice(7),'hex').toString('base64')};};
 const plan=load(join(dir,'publication/launch-plan.redacted.json')),pr=load(join(dir,'publication/launch-plan-verified.json'));assert(pr.verifiedByExactVersionRead);assert.equal(hash(plan),pr.sha256);assert.equal(Buffer.byteLength(JSON.stringify(plan)),pr.bytes);
 const old=JSON.parse(bases.ExecutionPlane.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS),now=Math.floor(Date.now()/1000);
 const increment=(s:string)=>s.replace(/:([0-9]+)$/,(_,n)=>':'+(Number(n)+1));
 const grant={...old,campaignId:manifest.campaign,deadline:proposeScientificRegistrationWindowV2(now).deadline,controllerArn:increment(old.controllerArn),workflowArn:increment(old.workflowArn),plan:{key:pr.key,version:pr.version_id,sha256:pr.sha256,bytes:pr.bytes},observerPlan:{...old.observerPlan,functionArn:increment(old.observerPlan.functionArn),workflowVersionArn:increment(old.observerPlan.workflowVersionArn)}};
 priceLaunchAdmissionV2(grant);
 const result=renewScientificCampaignTemplatesV2({execution:bases.ExecutionPlane,executionHash:baselineHashes.ExecutionPlane,control:bases.ControlPlane,controlHash:baselineHashes.ControlPlane,oldPlan:load(join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/publication/launch-plan.redacted.json')),plan,grant,scopeHash:manifest.scopeHash,validatorImageDigest:image.manifestDigest,observerCode:code('observer'),dispatcherCode:code('launching-dispatcher'),now,repairObserverPayload:true});
 const reviews:any={};
 for(const p of ['ExecutionPlane','ControlPlane']){
  const target=p==='ExecutionPlane'?result.execution:result.control;
  reviews[p]={baselineHash:baselineHashes[p],templateHash:hash(target),name:`step14b-obsrepair-${p==='ExecutionPlane'?'execution':'control'}-${randomUUID().replaceAll('-','')}`,added:p==='ExecutionPlane'?result.added:[],modified:p==='ExecutionPlane'?result.modified:result.controlModified,retained:p==='ExecutionPlane'?result.retainedVersionReplacements:[],retainedTasks:p==='ExecutionPlane'?renewalTaskIds:[]};save(p+'.redacted.json',target);
 }
 save(tasks.n,tasks.v);save('composition.json',result);save('scope.json',{at:new Date().toISOString(),inventory:inventory.n,runtimePolicies:inventory.n,taskInventory:tasks.n,versionIds:result.versionIds,reviews,grant,pins:result.pins,plannedVersions:result.plannedVersions,deadline:grant.deadline,deadlineUtc:new Date(grant.deadline*1000).toISOString(),fundingAuthorized:false,launchAuthorized:false});
 console.log(scrub({composed:true,reviews,deadlineUtc:new Date(grant.deadline*1000).toISOString()}));
}
function retain(){
 assert(!existsSync(join(out,'scope.json')),'retention template already frozen');
 const source=join(dir,'deployment'),old=load(join(source,'scope.json')),before=load(join(source,'ExecutionPlane.redacted.json'));
 assert.equal(hash(before),old.reviews.ExecutionPlane.templateHash);assert(!existsSync(join(source,'ExecutionPlane-execute-intent.json')),'superseded deployment attempted');
 reviewScientificRegistrationWindowV2(Math.floor(Date.now()/1000),old.deadline,7200);
 const inspected=latest(out,'inspection-complete-'),inventory=latest(dir,'preflight-complete-');fresh(inspected.v);fresh(inventory.v);assert(inspected.v.complete&&inventory.v.complete);
 const target=retainRenewalTasks(before),scope=structuredClone(old);
 scope.at=new Date().toISOString();scope.inventory=inventory.n;scope.taskInventory=inspected.n;scope.supersededExecutionChangeSet=old.reviews.ExecutionPlane.name;
 scope.reviews.ExecutionPlane={...old.reviews.ExecutionPlane,name:'step14b-renewal-retention-'+randomUUID().replaceAll('-',''),templateHash:hash(target),modified:[...old.reviews.ExecutionPlane.modified,...renewalTaskIds],retainedTasks:renewalTaskIds};
 assert.equal(scope.deadline,old.deadline);assert.deepEqual(scope.reviews.ControlPlane,old.reviews.ControlPlane);
 save('ExecutionPlane.redacted.json',target);save('ControlPlane.redacted.json',load(join(source,'ControlPlane.redacted.json')));
 for(const n of ['ControlPlane-create-intent.json','ControlPlane-create-ack.json','ControlPlane-upload-intent.json','ControlPlane-upload-ack.json','ControlPlane-upload-verified.json'])save(n,load(join(source,n)));
 save('scope.json',scope);console.log(scrub({preparedLocally:true,reviews:scope.reviews,deadlineUtc:scope.deadlineUtc}));
}
function initializeRecovery(){
 assert(recovery);assert(!existsSync(join(out,'scope.json')),'recovery attempt already frozen');
 const recoveryState=load(join(dir,'rollback-recovery/rollback-status-complete.json'));assert.equal(recoveryState.status,'UPDATE_ROLLBACK_COMPLETE');
 const source=join(dir,'deployment-retention'),previous=load(join(source,'scope.json'));
 const inventory=latest(dir,'preflight-complete-'),runtime=latest(dir,'runtime-policies-complete-'),tasks=latest(source,'inspection-complete-');
 for(const v of [inventory.v,runtime.v,tasks.v]){fresh(v);assert(v.complete);assert(Date.parse(v.completedAt)>Date.parse(recoveryState.at),'inventory predates recovery');}
 assert.equal(runtime.v.roles.length,13);assert.equal(runtime.v.managed.length,2);assert.equal(tasks.v.tasks.length,6);
 const oldInventory=load(join(dir,previous.inventory));
 for(const p of ['ExecutionPlane','ControlPlane']){
  const restored=inventory.v.checks.find((c:any)=>c.label===p).value,old=oldInventory.checks.find((c:any)=>c.label===p).value;
  assert.equal(restored.templateHash,baselineHashes[p]);assert.equal(restored.state.StackStatus,p==='ExecutionPlane'?'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');
  assert.equal(restored.resources.length,old.resources.length);
  for(const r of old.resources)assert.equal(restored.resources.find((x:any)=>x.LogicalResourceId===r.LogicalResourceId)?.PhysicalResourceId,r.PhysicalResourceId,'rollback physical identity changed');
 }
 reviewScientificRegistrationWindowV2(Math.floor(Date.now()/1000),previous.deadline,7200);
 const scope=structuredClone(previous);scope.at=new Date().toISOString();scope.inventory=inventory.n;scope.runtimePolicies=runtime.n;scope.taskInventory=tasks.n;
 scope.supersededExecutionChangeSet=previous.reviews.ExecutionPlane.name;
 scope.reviews.ExecutionPlane.name='step14b-renewal-recovery-'+randomUUID().replaceAll('-','');
 for(const p of ['ExecutionPlane','ControlPlane']){const t=load(join(source,p+'.redacted.json'));assert.equal(hash(t),previous.reviews[p].templateHash);save(p+'.redacted.json',t);}
 // The exact approved bytes and S3 version already exist. Re-read them during
 // prepare instead of republishing or overwriting immutable artifacts.
 for(const p of ['ExecutionPlane','ControlPlane'])save(p+'-upload-verified.json',load(join(source,p+'-upload-verified.json')));
 for(const n of ['ControlPlane-create-intent.json','ControlPlane-create-ack.json'])save(n,load(join(source,n)));
 save(tasks.n,tasks.v);save('baseline-verified.json',{at:new Date().toISOString(),rollback:recoveryState,inventory:inventory.n,runtimePolicies:runtime.n,taskInventory:tasks.n,allPhysicalIdsPreserved:true,complete:true});
 save('scope.json',scope);console.log(scrub({recoveryBaselineVerified:true,executionChangeSet:scope.reviews.ExecutionPlane.name,deadlineUtc:scope.deadlineUtc}));
}
async function remote(){
 if(recovery)assert(load(join(out,'baseline-verified.json')).complete);
 const scope=load(join(out,'scope.json')),r=scope.reviews[plane],target=load(join(out,plane+'.redacted.json'));assert.equal(hash(target),r.templateHash);
 const identity=op(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const {env}=assume('deploy-role');
 const state=()=>cli(['cloudformation','describe-stacks','--stack-name',stack(plane)],env).Stacks[0];
 const baseline=()=>{for(const p of ['ExecutionPlane','ControlPlane']){const deployed=p==='ExecutionPlane'&&plane==='ControlPlane'&&existsSync(join(out,'ExecutionPlane-verified.json'));assert.equal(hash(template(p,env)),deployed?scope.reviews[p].templateHash:baselineHashes[p],'live stack drift');}};
 const review=()=>{
  const normal=cli(['cloudformation','describe-change-set','--stack-name',stack(plane),'--change-set-name',r.name],env);save(plane+'-changes-'+randomUUID()+'.json',normal);
  if(normal.Status==='CREATE_PENDING'||normal.Status==='CREATE_IN_PROGRESS'){console.log(normal.Status);return false;}
  const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack(plane),'--change-set-name',r.name,'--include-property-values'],env);save(plane+'-detailed-'+randomUUID()+'.json',detailed);
  assert.equal(normal.ChangeSetId,detailed.ChangeSetId);assert.equal(normal.StackId,detailed.StackId);
  const inspect=plane==='ExecutionPlane'?reviewRetainedRenewalChanges:reviewRenewalChangeSet;
  inspect(bases[plane],target,r,normal);inspect(bases[plane],target,r,detailed,true);
  assert.equal(hash(template(plane,env,r.name)),r.templateHash);
  const s=state();assert.deepEqual(normal.Tags??[],s.Tags??[]);assert.deepEqual(normal.NotificationARNs??[],s.NotificationARNs??[]);
  save(plane+'-review-'+randomUUID()+'.json',{at:new Date().toISOString(),name:r.name,templateHash:r.templateHash,changes:normal.Changes,passed:true});console.log(plane+' change set review PASS');return true;
 };
 if(mode==='review'){baseline();review();return;}
 if(['prepare','execute'].includes(mode)){
  reviewScientificRegistrationWindowV2(Math.floor(Date.now()/1000),scope.deadline,7200);baseline();idle();cfnPolicyGate();
  const s=state();assert.equal(s.StackStatus,recovery&&plane==='ExecutionPlane'?'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  if(mode==='prepare'){
   if(recovery){
    assert.equal(plane,'ExecutionPlane','reuse and review the existing Control change set');assert(!existsSync(join(out,plane+'-create-intent.json')),'existing create intent; reconcile only');
    const receipt=load(join(out,plane+'-upload-verified.json')),p=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',credentials:p.credentials,maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
    const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;assert.equal(receipt.key,r.templateHash.slice(7)+'.json');assert.equal(receipt.sha256,r.templateHash);assert(receipt.version&&receipt.version!=='null');
    try{operation='s3:GetObjectVersion recovery template';const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:receipt.key,VersionId:receipt.version,ExpectedBucketOwner:account}));assert.equal(got.VersionId,receipt.version);assert.equal(got.ContentLength,receipt.bytes);assert.equal(contentHash(await got.Body!.transformToByteArray()),r.templateHash);save('ExecutionPlane-reused-template-'+randomUUID()+'.json',{at:new Date().toISOString(),...receipt,verified:true});}finally{s3.destroy();}
    baseline();save(plane+'-create-intent.json',{at:new Date().toISOString(),name:r.name,templateHash:r.templateHash,roleArn:s.RoleARN,parameters:s.Parameters,tags:s.Tags,notificationArns:s.NotificationARNs});
    const created=cli(['cloudformation','create-change-set','--stack-name',stack(plane),'--change-set-name',r.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${receipt.key}?versionId=${encodeURIComponent(receipt.version)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',r.name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)]:[]),...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],env);save(plane+'-create-ack.json',created);console.log(scrub({plane,name:r.name,created:true,executed:false,reusedExactPublishedTemplate:true}));return;
   }
   assert(!existsSync(join(out,plane+'-upload-intent.json')),'existing upload intent; reconcile only');
   const p=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',credentials:p.credentials,maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
   const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,key=r.templateHash.slice(7)+'.json',body=Buffer.from(JSON.stringify(target));assert(body.length<1000000);
   try{
    save(plane+'-upload-intent.json',{at:new Date().toISOString(),key,sha256:r.templateHash,bytes:body.length});operation='s3:PutObject renewal template';
    const ack=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(r.templateHash.slice(7),'hex').toString('base64')}));assert(ack.VersionId&&ack.VersionId!=='null');save(plane+'-upload-ack.json',{key,version:ack.VersionId,sha256:r.templateHash});
    operation='s3:GetObjectVersion renewal template';const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:ack.VersionId,ExpectedBucketOwner:account}));assert.equal(got.VersionId,ack.VersionId);assert.equal(got.ContentLength,body.length);assert.equal(contentHash(await got.Body!.transformToByteArray()),r.templateHash);save(plane+'-upload-verified.json',{key,version:ack.VersionId,sha256:r.templateHash,bytes:body.length});
    baseline();save(plane+'-create-intent.json',{at:new Date().toISOString(),name:r.name,templateHash:r.templateHash,roleArn:s.RoleARN,parameters:s.Parameters,tags:s.Tags,notificationArns:s.NotificationARNs});
    const created=cli(['cloudformation','create-change-set','--stack-name',stack(plane),'--change-set-name',r.name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(ack.VersionId)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',r.name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)]:[]),...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],env);save(plane+'-create-ack.json',created);console.log(scrub({plane,name:r.name,created:true,executed:false}));
   }finally{s3.destroy();}return;
  }
  assert(!existsSync(join(out,plane+'-execute-intent.json')),'existing execution intent: status/reconcile, never replay');
  if(plane==='ControlPlane')assert(existsSync(join(out,'ExecutionPlane-verified.json')),'ExecutionPlane readback required');
  assert(review(),'change set not ready');
  // Both previews must be reviewed before the first stack is changed.
  for(const p of ['ExecutionPlane','ControlPlane']){const records=readdirSync(out).filter(n=>n.startsWith(p+'-review-'));assert(records.some(n=>{const v=load(join(out,n));return v.passed&&v.name===scope.reviews[p].name&&v.templateHash===scope.reviews[p].templateHash;}),'other preview not reviewed');}
  baseline();idle();save(plane+'-execute-intent.json',{at:new Date().toISOString(),name:r.name,templateHash:r.templateHash});
  cli(['cloudformation','execute-change-set','--stack-name',stack(plane),'--change-set-name',r.name,'--client-request-token',r.name],env);save(plane+'-execute-ack.json',{at:new Date().toISOString(),accepted:true});console.log(plane+' execution accepted; no workloads invoked');return;
 }
 assert(existsSync(join(out,plane+'-execute-intent.json')));const s=state(),intent=load(join(out,plane+'-execute-intent.json'));
 const events=cli(['cloudformation','describe-stack-events','--stack-name',stack(plane)],env).StackEvents;
 const failed=events.filter((e:any)=>(e.ClientRequestToken===r.name||Date.parse(e.Timestamp)>=Date.parse(intent.at))&&(/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??'')));
 save(plane+'-status-'+randomUUID()+'.json',{at:new Date().toISOString(),status:s.StackStatus,events});assert.equal(failed.length,0,'CloudFormation failure: '+JSON.stringify(failed.map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason,time:e.Timestamp}))));console.log(s.StackStatus);if(mode==='status')return;
 assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template(plane,env)),r.templateHash);
 const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack(plane)],env).StackResourceSummaries;
 const inventory=load(join(dir,scope.inventory)),old=inventory.checks.find((c:any)=>c.label===plane).value.resources;
 assert.equal(resources.length,Object.keys(target.Resources).length);
 for(const item of old){const actual=resources.find((c:any)=>c.LogicalResourceId===item.LogicalResourceId);assert(actual);if(![...r.retained,...(r.retainedTasks??[])].includes(item.LogicalResourceId))assert.equal(actual.PhysicalResourceId,item.PhysicalResourceId,'unexpected physical replacement');}
 save(plane+'-resources-'+randomUUID()+'.json',resources);
 if(plane==='ExecutionPlane'){
  const tasks=load(join(out,scope.taskInventory));assert.equal(tasks.tasks.length,6);
  for(const item of tasks.tasks){
   const previous=op(['ecs','describe-task-definition','--task-definition',item.arn]).taskDefinition;assert.equal(previous.status,'ACTIVE');assert.equal(previous.taskDefinitionArn,item.arn);assert.deepEqual(taskRuntimeConfiguration(previous),taskRuntimeConfiguration(item.actual.taskDefinition),'old pinned task changed');
   const actualArn=resources.find((x:any)=>x.LogicalResourceId===item.logical).PhysicalResourceId;
   const current=actualArn===item.arn?previous:op(['ecs','describe-task-definition','--task-definition',actualArn]).taskDefinition;assert.equal(current.status,'ACTIVE');assert.deepEqual(taskRuntimeConfiguration(current),taskRuntimeConfiguration(previous),'replacement runtime properties differ');
   save(item.logical+'-retention-readback-'+randomUUID()+'.json',{oldArn:item.arn,currentArn:actualArn,oldStillActive:true,configurationUnchanged:true,oldRetainedOutsideStack:actualArn!==item.arn});
  }
  for(const kind of ['Validator','Finalizer','Observer','Dispatcher','Controller']){
   const name='adaptive-rho-dev-scientific-'+kind.toLowerCase(),arn=scope.plannedVersions[kind.toLowerCase()],version=arn.split(':').at(-1),props=target.Resources['ScientificV2'+kind+'Function'].Properties;
   const f=op(['lambda','get-function','--function-name',name,'--qualifier',version,'--query','{Configuration:Configuration,ImageUri:Code.ResolvedImageUri}']);assert.equal(f.Configuration.State,'Active');assert.equal(f.Configuration.FunctionArn,arn);assert.equal(f.Configuration.Version,version);
   assert.deepEqual(f.Configuration.Environment.Variables,props.Environment.Variables);for(const k of ['MemorySize','Timeout','Architectures','PackageType'])if(props[k]!==undefined)assert.deepEqual(f.Configuration[k],props[k]);
   assert.equal(f.Configuration.Role,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${kind.toLowerCase()}`);
   const versionId=scope.versionIds?.[kind]??'ScientificV2Renewal'+kind+'Version';
   if(kind==='Validator')assert.equal(f.ImageUri,props.Code.ImageUri);else assert.equal(f.Configuration.CodeSha256,target.Resources[versionId].Properties.CodeSha256);
   assert.equal(resources.find((x:any)=>x.LogicalResourceId===versionId).PhysicalResourceId,arn);
   const previous=inventory.checks.find((c:any)=>c.label===kind+'-versions').value.versions.filter((v:any)=>v.Version!=='$LATEST');
   for(const v of previous){const prior=op(['lambda','get-function','--function-name',name,'--qualifier',v.Version,'--query','Configuration']);for(const k of ['FunctionArn','Version','CodeSha256','Role','Environment','MemorySize','Timeout','Architectures','Layers','Runtime','Handler'])assert.deepEqual(prior[k],v[k],'old published version changed '+name+'/'+k);}
   save(kind+'-readback-'+randomUUID()+'.json',f);
  }
  for(const [id,key]of [['ScientificV2FinalizerCompanion','companion'],['ScientificV2ObserverWorkflow','observerWorkflow'],['ScientificV2LaunchWorkflow','launch']]){
   const f=op(['stepfunctions','describe-state-machine','--state-machine-arn',scope.plannedVersions[key]]);assert.equal(f.status,'ACTIVE');assert.equal(f.type,'STANDARD');assert.deepEqual(JSON.parse(f.definition),target.Resources[id].Properties.Definition);assert.equal(resources.find((x:any)=>x.LogicalResourceId===id+'Version').PhysicalResourceId,f.stateMachineArn);
   const oldFlow=inventory.checks.find((c:any)=>c.label===id+'-versions').value;
   for(const v of oldFlow.versions){const prior=op(['stepfunctions','describe-state-machine','--state-machine-arn',v.stateMachineVersionArn]);assert.equal(prior.status,'ACTIVE');if(v.stateMachineVersionArn===oldFlow.versions[0].stateMachineVersionArn)assert.deepEqual(JSON.parse(prior.definition),JSON.parse(oldFlow.live.definition));}
   save(id+'-readback-'+randomUUID()+'.json',f);
  }
  for(const id of r.modified.filter((id:string)=>target.Resources[id].Type==='AWS::IAM::Role')){const p=target.Resources[id].Properties;for(const expected of p.Policies){const actual=op(['iam','get-role-policy','--role-name',p.RoleName,'--policy-name',expected.PolicyName]);assert.deepEqual(actual.PolicyDocument,expected.PolicyDocument);}}
  for(const id of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB']){const p=target.Resources[id].Properties,arn=`arn:aws:iam::${account}:policy/${p.ManagedPolicyName}`,m=op(['iam','get-policy','--policy-arn',arn]),v=op(['iam','get-policy-version','--policy-arn',arn,'--version-id',m.Policy.DefaultVersionId]);assert.deepEqual(v.PolicyVersion.Document,p.PolicyDocument);}
  // Existing inspection authority covers dispatcher simulation only. Observer
  // is checked by exact active-policy readback above plus structural tests;
  // do not broaden IAM merely to add an optional simulator probe.
  for(const edge of scientificVersionStartEdgesV2(target).filter(e=>e.role==='ScientificV2DispatcherRole')){
   const statement=scientificVersionStartStatementV2(edge.versionArn),wanted=edge.versionArn.split(':').at(-1)!;
   for(const qualifier of [wanted,'999999','LATEST',null]){
    const context:any[]=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
     {ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['SCIENTIFIC_CAMPAIGN#'+manifest.campaign],ContextKeyType:'stringList'}];
    if(qualifier!==null)context.push({ContextKeyName:'states:StateMachineQualifier',ContextKeyValues:[qualifier],ContextKeyType:'stringList'});
    const result=op(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/${edge.roleName}`,'--action-names','states:StartExecution','--resource-arns',statement.Resource,'--context-entries',JSON.stringify(context)]);
    assert.equal(result.EvaluationResults.length,1);assert.equal(result.EvaluationResults[0].EvalDecision,qualifier===wanted?'allowed':'implicitDeny');save('qualifier-'+edge.kind+'-'+(qualifier??'none')+'-'+randomUUID()+'.json',result);
   }
  }
  save('qualifier-verification-scope-'+randomUUID()+'.json',{dispatcherLiveSimulations:8,observerExactActivePolicyReadback:true,observerLiveSimulation:false,reason:'Existing simulation authority is dispatcher-scoped; no IAM expansion or runtime invocation.'});
 }else{
  const props=target.Resources.ScientificV2Workflow80641A01.Properties;
  const actual=op(['stepfunctions','describe-state-machine','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${props.StateMachineName}`]);
  assert.equal(actual.status,'ACTIVE');assert.equal(actual.type,'STANDARD');assert.deepEqual(JSON.parse(actual.definition),JSON.parse(resolveRenewalValue(props.DefinitionString,target,resources,account)));
  assert.equal(actual.roleArn,resolveRenewalValue(props.RoleArn,target,resources,account));
  const policy=target.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties,role=resolveRenewalValue(policy.Roles[0],target,resources,account);
  const active=op(['iam','get-role-policy','--role-name',role,'--policy-name',policy.PolicyName]);assert.deepEqual(active.PolicyDocument,resolveRenewalValue(policy.PolicyDocument,target,resources,account));save('control-runtime-'+randomUUID()+'.json',{workflow:actual,policy:active});
 }
 idle();save(plane+'-verified.json',{at:new Date().toISOString(),name:r.name,templateHash:r.templateHash,status:s.StackStatus,physicalResources:resources.length,runtimeInvoked:false});console.log(plane+' postdeployment readback PASS');
}
(async()=>{if(mode==='retain')retain();else if(mode==='initialize')initializeRecovery();else if(mode==='compose')historicalComposeNotInvoked();else await remote();})().catch((e:any)=>{const f={at:new Date().toISOString(),mode:requestedMode,plane,operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-'+randomUUID()+'.json',f);console.error(scrub(f));process.exitCode=1;});
