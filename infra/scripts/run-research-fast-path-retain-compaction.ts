/** Exact ExecutionPlane compaction and optional retained worker image replacement. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {assertResearchFastPathTemplateQuota,retainedScientificVersionFunctionName} from '../lib/research-fast-path-template-quota.js';
import {inspectAdaptiveWorkerRenewal} from '../lib/adaptive-runtime-renewal.js';

const [action,packetPath,proofPath,...extra]=process.argv.slice(2);
assert.equal(extra.length,0);
assert(['publish-worker','publish','create','review','execute','verify'].includes(action));
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;};
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const sha=(bytes:string|Buffer)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const packetBytes=readFileSync(within(packetPath)),packetHash=sha(packetBytes);
const packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
const account=packet.context.account,region='us-east-1',campaign=packet.context.campaignId;
assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,account);
const proofBytes=readFileSync(within(proofPath)),proofHash=sha(proofBytes);
assert.equal(process.env.RESEARCH_FAST_PATH_RETAIN_PROOF_HASH,proofHash);
const proof=JSON.parse(proofBytes.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
const out=within(`artifacts/research-fast-path/20261009-simplified-path/qualified-e2e-${campaign}/retain-compaction`);
mkdirSync(out,{recursive:true});
const file=(name:string)=>join(out,name),load=(name:string)=>read(file(name));
const now=()=>new Date().toISOString();
function save(name:string,value:unknown){
 const bytes=JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
 const fd=openSync(file(name),'wx',0o600);
 try{writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
 return sha(bytes);
}
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
 const result=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{
  env:{...env,AWS_MAX_ATTEMPTS:'1'},encoding:'utf8',windowsHide:true,timeout:120000,
  maxBuffer:32e6,stdio:['ignore','pipe','pipe'],
 }).trim();
 return result?JSON.parse(result):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function role(kind:'deploy'|'file-publishing'){
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-role-${account}-${region}`,'--role-session-name','rfp-retain-compaction','--duration-seconds','900']).Credentials;
 assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
 return {accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken};
}
const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const deploy=role('deploy'),env={...process.env,AWS_ACCESS_KEY_ID:deploy.accessKeyId,AWS_SECRET_ACCESS_KEY:deploy.secretAccessKey,AWS_SESSION_TOKEN:deploy.sessionToken};
const cf=(args:string[])=>cli(['cloudformation',...args],env);
const stack='AdaptiveRhoPlatform-dev-ExecutionPlane',bucket=`cdk-hnb659fds-assets-${account}-${region}`;
assert.equal(proof.stack,stack);
const worker=proof.workerImageReplacement as undefined|{
 oldTaskDefinition:string;oldImageDigest:string;newImageDigest:string;manifestPath:string;manifestSha256:string;
 scratchReplay?:{path:string;sha256:string};
 versionedResultReplay?:{path:string;sha256:string};
};
const workerId='AdaptiveWorkerTask';
const workerImageUri=(digest:string)=>`${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${digest}`;
assert(!(worker?.scratchReplay&&worker.versionedResultReplay),'choose one worker replacement proof');
const workerRepair=worker?.versionedResultReplay?'versioned-result':worker?.scratchReplay?'fargate-scratch':'gateway-deadline';
const workerReleaseTag=`step14b-adaptive-worker-${workerRepair}-${campaign.split('-').at(-1)!.slice(0,8)}`;
let workerManifest:any;
if(worker){
 const manifestBytes=readFileSync(within(worker.manifestPath));
 assert.equal(sha(manifestBytes),worker.manifestSha256);
 const manifest=workerManifest=JSON.parse(manifestBytes.toString('utf8'));
 if(worker.versionedResultReplay){
  const replayBytes=readFileSync(within(worker.versionedResultReplay.path));
  assert.equal(sha(replayBytes),worker.versionedResultReplay.sha256);
  const replay=JSON.parse(replayBytes.toString('utf8'));
  assert.equal(manifest.role,'worker');
  assert.equal(manifest.remoteTag,workerReleaseTag);
  assert.equal(manifest.baseImageDigest,worker.oldImageDigest);
  assert.equal(manifest.installedCheck.status,'PASS_INSTALLED_RUNTIME');
  assert.equal(manifest.installedCheck.network,false);
  assert.match(manifest.codeHash,/^sha256:[a-f0-9]{64}$/);
  assert.equal(replay.status,'PASS_VERSION_PINNED_RESULT_STAGE5');
  assert.equal(replay.workerDigest,worker.newImageDigest);
  assert.equal(replay.scratchVolumeFromExactImage,true);
  assert.equal(replay.usedTmpfs,false);
  assert.equal(replay.awsWrites,0);
  assert.equal(replay.result.completedLocalWorkers,2);
  assert.equal(replay.result.callbacks,1);
  assert.equal(replay.result.trace.workers.resultList??0,0);
  assert.deepEqual(replay.result.verifiedStages,['execution','reduction']);
 }else if(worker.scratchReplay){
  const replayBytes=readFileSync(within(worker.scratchReplay.path));
  assert.equal(sha(replayBytes),worker.scratchReplay.sha256);
  const replay=JSON.parse(replayBytes.toString('utf8'));
  assert.equal(manifest.schema,'research-fast-path.adaptive-scratch-worker-image.1');
  assert.equal(manifest.installedWorker.status,'PASS_INSTALLED_RUNTIME');
  assert.equal(manifest.remoteTag,workerReleaseTag);assert.equal(manifest.oldImageDigest,worker.oldImageDigest);
  assert.deepEqual(manifest.newScratch,{uid:65532,gid:65532,scratchUid:65532,scratchGid:65532,scratchMode:'700',result:'PASS'});
  assert.equal(manifest.oldScratch.result,'EACCES');
  assert.equal(replay.status,'PASS_SCRATCH_VOLUME_STAGE5_TO_PAIR');assert.equal(replay.scratchSeedImage,worker.newImageDigest);
  assert.equal(replay.usedTmpfs,false);assert.equal(replay.awsWrites,0);
 }else{
  assert.equal(manifest.runtime.status,'PASS_INSTALLED_RUNTIME');assert.equal(manifest.replay.status,'PASS_INSTALLED_DELAYED_GATEWAY');
  assert.equal(manifest.baseImageDigest,worker.oldImageDigest);
 }
 assert.equal(manifest.imageDigest,worker.newImageDigest);
 for(const digest of [worker.oldImageDigest,worker.newImageDigest])assert.match(digest,/^sha256:[a-f0-9]{64}$/);
 assert.notEqual(worker.oldImageDigest,worker.newImageDigest);
}
const describeWorker=(arn:string)=>op(['ecs','describe-task-definition','--task-definition',arn,'--include','TAGS']);
const stackState=(name=stack)=>cf(['describe-stacks','--stack-name',name]).Stacks[0];
function template(changeSet?:string){
 const body=cf(['get-template','--stack-name',stack,'--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])]).TemplateBody;
 return typeof body==='string'?JSON.parse(body):body;
}
const rows=proof.retainedRemovals as {logicalId:string;arn:string;resourceHash:string;codeSha256:string;policyAction:string}[];
assert(rows.length>0&&rows.length<=20);
const ids=rows.map(r=>r.logicalId).sort();
assert.equal(new Set(ids).size,ids.length);
for(const r of rows){
 const functionName=retainedScientificVersionFunctionName(r.logicalId);
 assert.match(r.arn,new RegExp(`^arn:aws:lambda:${region}:${account}:function:${functionName}:[1-9][0-9]*$`));
 assert.equal(r.policyAction,'Retain');
}
function readVersions(){
 return rows.map(r=>{
  const c=op(['lambda','get-function','--function-name',r.arn,'--query','Configuration']);
  assert.equal(c.FunctionArn,r.arn);assert.equal(c.CodeSha256,r.codeSha256);
  return {logicalId:r.logicalId,arn:r.arn,codeSha256:c.CodeSha256};
 });
}
const projectedHash=String(proof.expectedCompactionTemplateHash);assert.match(projectedHash,/^sha256:[a-f0-9]{64}$/);
const key=projectedHash.slice(7)+'.json',name='research-fast-path-retain-'+projectedHash.slice(7,23);
const definitionOnlyWorkflows:Record<string,string>={
 AdaptiveControllerWorkflow:'adaptive-controller',
 ScientificV2FinalizerCompanion:'scientific-finalizer-companion',
 ScientificV2LaunchWorkflow:'scientific-launch',
};
function workflowArn(id:string){
 return `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${definitionOnlyWorkflows[id]}`;
}
function assertLiveWorkflowDefinition(id:string,expected:any){
 const arn=workflowArn(id),live=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);
 assert.equal(live.stateMachineArn,arn);assert.equal(live.status,'ACTIVE');
 assert.deepEqual(JSON.parse(live.definition),expected.Resources[id].Properties.Definition);
}
function checkLive(requireWorkerPublished=true){
 const s=stackState();assert.equal(s.StackStatus,'UPDATE_COMPLETE');
 assert.equal(stackState('AdaptiveRhoPlatform-dev-ControlPlane').StackStatus,'UPDATE_COMPLETE');
 for(const state of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',state]).taskArns,[]);
 for(const flow of ['scientific-v2','scientific-observer','scientific-launch','scientific-finalizer-companion','adaptive-controller']){
  assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${flow}`,'--status-filter','RUNNING']).executions,[]);
 }
 const before=template();assert.equal(hash(before),proof.expectedLiveTemplateHash);
 const after=structuredClone(before);
 for(const row of rows){
  const r=before.Resources[row.logicalId];assert.equal(hash(r),row.resourceHash);
  assert.equal(r.Type,'AWS::Lambda::Version');assert.equal(r.DeletionPolicy,'Retain');assert.equal(r.UpdateReplacePolicy,'Retain');
  delete after.Resources[row.logicalId];
 }
 if(worker){
  const resource=cf(['describe-stack-resource','--stack-name',stack,'--logical-resource-id',workerId]).StackResourceDetail;
  assert.equal(resource.PhysicalResourceId,worker.oldTaskDefinition);
  const capacity=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
   JSON.stringify({pk:{S:'EXECUTION_GLOBAL'},sk:{S:'CAPACITY'}}),'--consistent-read']);
  assert.equal(capacity.Item?.active?.N,'0','worker replacement requires released capacity');
  const pinned=describeWorker(worker.oldTaskDefinition).taskDefinition,current=after.Resources[workerId];
  assert.equal(pinned.status,'ACTIVE');assert.equal(pinned.taskDefinitionArn,worker.oldTaskDefinition);
  assert.equal(pinned.containerDefinitions.length,1);assert.equal(pinned.containerDefinitions[0].image,workerImageUri(worker.oldImageDigest));
  assert.equal(current.Type,'AWS::ECS::TaskDefinition');assert.equal(current.DeletionPolicy,'Retain');assert.equal(current.UpdateReplacePolicy,'Retain');
  assert.equal(current.Properties.Family,'adaptive-rho-dev-adaptive-execution');assert.equal(current.Properties.ContainerDefinitions.length,1);
  assert.equal(current.Properties.ContainerDefinitions[0].Name,'worker');assert.equal(current.Properties.ContainerDefinitions[0].Image,workerImageUri(worker.oldImageDigest));
  current.Properties.ContainerDefinitions[0].Image=workerImageUri(worker.newImageDigest);
  if(requireWorkerPublished){
   const images=op(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageDigest=${worker.newImageDigest}`]).imageDetails;
   assert.equal(images.length,1);assert.equal(images[0].imageDigest,worker.newImageDigest);
  }
 }
 const serialized=JSON.stringify(after);
 for(const id of ids)assert(!serialized.includes(id),`retained version is still referenced: ${id}`);
 assert.equal(sha(serialized),projectedHash);
 assertResearchFastPathTemplateQuota(after);
 return {s,before,bytes:Buffer.from(serialized)};
}
function reviewed(changeSetId:string,before:any){
 const views=['--no-include-property-values','--include-property-values'].map(flag=>
  cf(['describe-change-set','--change-set-name',changeSetId,flag]));
 const proposed=template(changeSetId);assert.equal(hash(proposed),projectedHash);
 const verifiedDefinitionOnlyRows:string[]=[];
 for(const [index,view] of views.entries()){
  assert.equal(view.ChangeSetId,changeSetId);assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
  assert.equal(view.NextToken,undefined);
  const removals=view.Changes.filter((c:any)=>c.ResourceChange.Action==='Remove');
  assert.deepEqual(removals.map((c:any)=>c.ResourceChange.LogicalResourceId).sort(),ids);
  for(const change of removals){
   const r=change.ResourceChange,expected=rows.find(e=>e.logicalId===r.LogicalResourceId)!;
   assert.equal(change.Type,'Resource');assert.equal(r.Action,'Remove');assert.equal(r.ResourceType,'AWS::Lambda::Version');
   assert.equal(r.PolicyAction,'Retain');assert.equal(r.PhysicalResourceId,expected.arn);
  }
  const extras=view.Changes.filter((c:any)=>c.ResourceChange.Action!=='Remove');
  const workerChange=extras.filter((c:any)=>c.ResourceChange.LogicalResourceId===workerId);
  assert.equal(workerChange.length,worker?1:0);
  if(worker){
   const change=workerChange[0],r=change.ResourceChange;
   assert.equal(change.Type,'Resource');assert.equal(r.ResourceType,'AWS::ECS::TaskDefinition');assert.equal(r.Action,'Modify');
   assert.equal(r.Replacement,'True');assert.equal(r.PolicyAction,'ReplaceAndRetain');assert.equal(r.PhysicalResourceId,worker.oldTaskDefinition);
   assert.deepEqual(r.Scope,['Properties']);assert(r.Details.length>0);
   for(const d of r.Details){
    assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.Evaluation,'Static');
    assert.equal(d.Target.Attribute,'Properties');assert.equal(d.Target.Name,'ContainerDefinitions');assert.equal(d.Target.RequiresRecreation,'Always');
   }
  }
  const passive=extras.filter((c:any)=>c.ResourceChange.LogicalResourceId!==workerId);
  if(index===0)assert.deepEqual(passive,[]);
  // Property view can report reordered ASL JSON as different truncation
  // signatures. Accept only known definition rows proved unchanged in both
  // complete templates and by an independent live Step Functions read.
  for(const change of passive){
   const r=change.ResourceChange,id=r.LogicalResourceId;
   assert(Object.hasOwn(definitionOnlyWorkflows,id));assert(!verifiedDefinitionOnlyRows.includes(id));
   assert.equal(change.Type,'Resource');assert.equal(r.Action,'Modify');assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');
   assert.equal(r.PhysicalResourceId,workflowArn(id));assert.equal(r.Replacement,'False');assert.equal(r.PolicyAction,undefined);
   assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details.length,1);
   const detail=r.Details[0],target=detail.Target;
   assert.equal(detail.ChangeSource,'DirectModification');assert.equal(detail.Evaluation,'Static');
   assert.equal(target.Attribute,'Properties');assert.equal(target.Name,'Definition');assert.equal(target.Path,'/Properties/Definition');
   assert.equal(target.RequiresRecreation,'Never');assert.equal(target.AttributeChangeType,'Modify');
   for(const value of [target.BeforeValue,target.AfterValue])assert.match(value,/^\(Truncated-Signature\):[a-f0-9]{64}$/);
   assert.deepEqual(proposed.Resources[id],before.Resources[id]);
   assertLiveWorkflowDefinition(id,before);
   verifiedDefinitionOnlyRows.push(id);
  }
 }
 return {standardHash:hash(views[0].Changes),detailedHash:hash(views[1].Changes),projectedHash,ids,verifiedDefinitionOnlyRows:verifiedDefinitionOnlyRows.sort()};
}
async function main(){
 if(action==='verify'){
  assert(existsSync(file('execute-intent.json')));
  cf(['wait','stack-update-complete','--stack-name',stack]);
  const after=template();assert.equal(stackState().StackStatus,'UPDATE_COMPLETE');assert.equal(hash(after),projectedHash);
  const unchangedWorkflows=load('review.json').verifiedDefinitionOnlyRows;
  for(const id of unchangedWorkflows)assertLiveWorkflowDefinition(id,after);
  const physical=readVersions();
  let workerRuntime;
  if(worker){
   const resource=cf(['describe-stack-resource','--stack-name',stack,'--logical-resource-id',workerId]).StackResourceDetail;
   const observed=inspectAdaptiveWorkerRenewal(account,worker.oldImageDigest,worker.newImageDigest,
    describeWorker(worker.oldTaskDefinition),describeWorker(resource.PhysicalResourceId));
   workerRuntime={schemaVersion:'research-fast-path.adaptive-worker-renewal.1',oldTaskDefinition:worker.oldTaskDefinition,
    oldImageDigest:worker.oldImageDigest,taskDefinition:observed.taskDefinition,imageDigest:observed.imageDigest,
    manifestSha256:worker.manifestSha256,taskTemplateHash:hash(after.Resources[workerId])};
   save('worker-runtime.json',workerRuntime);
  }
  save('completion.json',{packetHash,proofHash,projectedHash,physical,unchangedWorkflows,at:now()});
  console.log(JSON.stringify({status:'PASS',action,retained:physical.length,workerRuntime,awsWrites:0}));return;
 }
 if(action==='publish-worker'){
  assert(worker&&workerManifest);checkLive(false);
  const repo='adaptive-rho-dev-workers',registry=`${account}.dkr.ecr.${region}.amazonaws.com`,remote=`${registry}/${repo}:${workerReleaseTag}`;
  const repository=op(['ecr','describe-repositories','--repository-names',repo]).repositories[0];
  assert.equal(repository.imageTagMutability,'IMMUTABLE');assert(!repository.imageTagMutabilityExclusionFilters?.length);
  const readImage=()=>op(['ecr','describe-images','--repository-name',repo,'--image-ids',`imageTag=${workerReleaseTag}`]).imageDetails[0];
  try{readImage();assert.fail('immutable worker tag already exists; use read-only reconciliation');}
  catch(error:any){if(!String(error?.stderr??error?.message).includes('ImageNotFoundException'))throw error;}
  const localTag=workerManifest.localTag;
  assert.match(localTag,/^adaptive-rho-adaptive-worker:[a-z0-9-]+$/);
  const inspected=JSON.parse(execFileSync('docker',['image','inspect',localTag],{encoding:'utf8',timeout:30000}));
  assert.equal(inspected.length,1);
  const image=inspected[0];
  assert.equal(image.Id,worker.newImageDigest);assert.equal(image.Os,'linux');assert.equal(image.Architecture,'amd64');
  if(worker.scratchReplay||worker.versionedResultReplay){
   assert.equal(image.Config.User,'65532:65532');assert.deepEqual(image.Config.Volumes,{'/tmp':{}});
  }
  save('worker-publish-intent.json',{packetHash,proofHash,manifestSha256:worker.manifestSha256,imageDigest:worker.newImageDigest,remote,at:now()});
  const password=execFileSync('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region',region],
   {encoding:'utf8',timeout:30000,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
  execFileSync('docker',['login','--username','AWS','--password-stdin',registry],{input:password,timeout:30000,stdio:['pipe','ignore','pipe']});
  execFileSync('docker',['tag',localTag,remote],{timeout:30000});
  execFileSync('docker',['push',remote],{timeout:600000,stdio:['ignore','pipe','pipe']});
  const published=readImage();
  assert.equal(published.imageDigest,worker.newImageDigest);assert(published.imageTags.includes(workerReleaseTag));
  save('worker-publish-ack.json',{packetHash,proofHash,manifestSha256:worker.manifestSha256,imageDigest:worker.newImageDigest,remote,at:now()});
  console.log(JSON.stringify({status:'PASS',action,imageDigest:worker.newImageDigest,awsWrites:1}));return;
 }
 const live=checkLive();
 if(action==='publish'){
  const physical=readVersions();
  save('publish-intent.json',{packetHash,proofHash,projectedHash,bucket,key,physical,at:now()});
  const s3=new S3Client({region,credentials:role('file-publishing'),maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
  try{
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,IfNoneMatch:'*',ExpectedBucketOwner:account,Body:live.bytes,
    ChecksumSHA256:Buffer.from(projectedHash.slice(7),'hex').toString('base64')}));
   assert(put.VersionId&&put.VersionId!=='null');
   const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));
   assert.equal(got.VersionId,put.VersionId);assert(got.Body);assert.deepEqual(Buffer.from(await got.Body.transformToByteArray()),live.bytes);
   save('publish-ack.json',{key,versionId:put.VersionId,projectedHash,at:now()});
  }finally{s3.destroy();}
 }else if(action==='create'){
  const pub=load('publish-ack.json');assert.equal(pub.key,key);assert.equal(pub.projectedHash,projectedHash);
  save('create-intent.json',{name,key,versionId:pub.versionId,projectedHash,at:now()});
  const s=live.s,created=cf(['create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE',
   '--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(pub.versionId)}`,
   '--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
   ...(s.Parameters?.length?['--parameters',...s.Parameters.map((p:any)=>`ParameterKey=${p.ParameterKey},UsePreviousValue=true`)]:[]),
   ...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),
   ...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])]);
  const readback=cf(['describe-change-set','--change-set-name',created.Id]);
  assert.equal(readback.ChangeSetId,created.Id);assert.equal(readback.StackId,s.StackId);
  save('create-ack.json',{changeSetId:created.Id,at:now()});
 }else{
  const changeSetId=load('create-ack.json').changeSetId.replaceAll('<ACCOUNT_ID>',account);
  if(action==='review')cf(['wait','change-set-create-complete','--change-set-name',changeSetId]);
  const review=reviewed(changeSetId,live.before);
  if(action==='review')save('review.json',review);
  else{
   assert.deepEqual(review,load('review.json'));readVersions();
   save('execute-intent.json',{changeSetId,review,at:now()});
   cf(['execute-change-set','--change-set-name',changeSetId,'--client-request-token',name]);
   const state=cf(['describe-change-set','--change-set-name',changeSetId]);assert.equal(state.ChangeSetId,changeSetId);
   save('execute-ack.json',{changeSetId,executionStatus:state.ExecutionStatus,at:now()});
  }
 }
 console.log(JSON.stringify({status:'PASS',action,awsWrites:action==='review'?0:1}));
}
void main().catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;});
