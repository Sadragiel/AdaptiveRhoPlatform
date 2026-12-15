/** ADAPTIVE-HOST-RELEASE-PREPARE only. No execute branch, active IAM/ECR-policy
 * writes, invocations or workload launches. One immutable image and one template/
 * change set. Durable intents prohibit retries after uncertain acknowledgements.
 * Account IDs and temporary credentials never persist in evidence. */
import assert from 'node:assert/strict';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {S3Client,PutObjectCommand,GetObjectCommand,GetBucketVersioningCommand} from '@aws-sdk/client-s3';
import {adaptiveHostReleasePin as pin,inspectAdaptiveHostReleaseManifest,reviewAdaptiveHostReleaseChangeSet} from '../lib/adaptive-host-release.js';
import {patchAdaptiveConfiguredHosts} from '../lib/adaptive-host-release-template.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {AdaptiveRegistryDeploymentProfile} from '../lib/adaptive-registered-hosts.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),
 dir=join(artifacts,'adaptive-host-release-20260917'),mode=process.argv[2],gateFolder=process.argv[3],
 stack='AdaptiveRhoPlatform-dev-ExecutionPlane',controlStack='AdaptiveRhoPlatform-dev-ControlPlane',
 preview='adaptive-host-release-review-95ca9679-d791-42f9-86d0-4c79f44a4c78',
 worker='adaptive-worker-package-3c77bda3ea57496bb132b7d63008e76a';
let account='',operation='local',calls=0;
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),
 scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),
 load=(path:string,identity=account)=>JSON.parse(readFileSync(join(artifacts,path),'utf8').replaceAll('<ACCOUNT_ID>',identity)),
 bytes=(path:string)=>readFileSync(join(artifacts,path));
function save(name:string,value:unknown){const fd=openSync(join(dir,name+'.json'),'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','ecs:list-tasks','stepfunctions:list-executions',
 'cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources',
 'cloudformation:create-change-set','cloudformation:describe-change-set','ecr:describe-repositories',
 'ecr:get-repository-policy','ecr:list-images','ecr:describe-images','ecr:batch-get-image','iam:simulate-principal-policy']);
function command(bin:string,args:string[],input?:string,env?:NodeJS.ProcessEnv){operation=bin+':'+args.slice(0,2).join(':');
 return execFileSync(bin,args,{encoding:'utf8',input,windowsHide:true,timeout:30000,maxBuffer:16e6,
  stdio:['pipe','pipe','pipe'],env:{...(env??process.env),AWS_MAX_ATTEMPTS:'1'}});}
function cli(args:string[],env?:NodeJS.ProcessEnv){assert(mode!=='local');assert(allowed.has(args.slice(0,2).join(':')));assert(++calls<=100);
 if(args[0]==='cloudformation'&&args[1]==='create-change-set')assert.equal(mode,'prepare');
 return JSON.parse(command('aws',[...args,...(env?[]:['--profile','adaptive-rho-deploy']),'--region','us-east-1','--output','json','--no-cli-pager'],undefined,env));}
function assume(kind:'deploy-role'|'file-publishing-role'){return cli(['sts','assume-role','--role-arn',
 `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name','adaptive-host-'+mode,'--duration-seconds','900']).Credentials;}
const envFor=(c:any)=>({...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken});
function template(name:string,env?:NodeJS.ProcessEnv,change?:string){const body=cli(['cloudformation','get-template','--stack-name',name,
 '--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof body==='string'?JSON.parse(body):body;}
function localPins(){
 const qa=load(pin.folder+'/verification-1789598276959/verification.json'),pkg=load(pin.folder+'/package.json');
 assert.equal(qa.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(qa.imageId,pin.index);
 assert.equal(qa.packageHash,'sha256:da844794047d35a1d9617f97aa36057984a7a6ada02be97137b322f0a4660f1a');
 assert.equal(contentHash(bytes(pin.folder+'/package.json')),qa.packageHash);
 for(const [file,digest]of Object.entries(qa.sourcePins))assert.equal(contentHash(readFileSync(join(root,file))),digest,'source drift: '+file);
 for(const [file,digest]of Object.entries(pkg.hashes))assert.equal(contentHash(bytes(pin.folder+'/'+file)),digest);
 for(const [file,digest]of Object.entries(pkg.controllerPins))assert.equal(contentHash(bytes(pin.folder+'/controller/'+file)),digest);
 for(const [file,digest]of Object.entries(pkg.equationPins))assert.equal(contentHash(bytes(pin.folder+'/python/'+file)),digest);
 assert.equal(pkg.hashes['host.cjs'],pin.hostCode);assert.equal(pkg.hashes['host-runtime.json'],pin.hostRuntime);
 const review=load(preview+'/review.json');
 for(const [file,digest]of Object.entries(review.sourcePins))assert.equal(contentHash(readFileSync(join(root,file))),digest);
 for(const [file,digest]of Object.entries(review.files))assert.equal(hash(load(preview+'/'+file)),digest);
 return{qa,pkg};
}
function plan(baseline:any,summary:any,readback:any,identity:string){
 const pkg=load(pin.folder+'/package.json'),wp=load(worker+'/package.json'),qa=load(pin.folder+'/verification-1789598276959/verification.json'),
 workerDigest='sha256:2653ecf504bfd7df5a68ad90572221f183f9739683bdaee124161db8e8f7cf98',
 runtime={cluster:`arn:aws:ecs:us-east-1:${identity}:cluster/adaptive-rho-dev-execution`,taskDefinition:readback.taskDefinition,
  imageDigest:workerDigest,codeRevision:'6d7b466af25e52d419254740b9fa75e9983b02d9',workerDllSha256:wp.pins['AdaptiveRho.Worker.dll'],
  taskRole:`arn:aws:iam::${identity}:role/adaptive-rho-dev-adaptive-worker`,executionRole:`arn:aws:iam::${identity}:role/adaptive-rho-dev-adaptive-task-execution`,
  subnetIds:summary.Parameters.find((v:any)=>v.ParameterKey==='ReviewedPublicSubnets').ParameterValue.split(','),
  securityGroupId:summary.Outputs.find((v:any)=>v.OutputKey==='WorkerSecurityGroupId').OutputValue,
  bucket:`adaptive-rho-dev-artifacts-${identity}-us-east-1`,taskSeconds:60,stopGraceSeconds:30},
 inventory={schemaVersion:'14B.adaptive-build-inventory.1',hostPlatformDigest:pin.platform,hostPackageHash:contentHash(bytes(pin.folder+'/package.json')),
  hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json'],workerPlatformDigest:workerDigest,
  workerPackageHash:contentHash(bytes(worker+'/package.json')),workerRuntimeHash:wp.hashes['runtime.json'],runtime,
  taskTemplateHash:hash(baseline.Resources.AdaptiveWorkerTask),equationSourceHash:qa.runtime.equationSourceHash},
 profile:AdaptiveRegistryDeploymentProfile={schemaVersion:'14B.adaptive-registry-deployment.2',parentCampaign:'v2-adaptive-acceptance-20260917',
  adaptiveCampaign:'adaptive-acceptance-20260917',runtime,runtimeInventoryHash:hash(inventory),validatorSourceHash:qa.runtime.equationSourceHash,
  executionEnvironment:'aws',controller:{executionName:'adaptive-acceptance-20260917'},gateway:{roleId:readback.workerRoleId,urlDomain:readback.urlDomain}},
 patch=patchAdaptiveConfiguredHosts(baseline,hash(baseline),profile,pin.platform);
 assert.equal(Object.keys(baseline.Resources).length,117);assert.equal(Object.keys(patch.template.Resources).length,130);
 for(const [key,value]of Object.entries(baseline))if(key!=='Resources')assert.deepEqual(patch.template[key],value);
 for(const [id,value]of Object.entries(baseline.Resources))if(id!=='AdaptiveGatewayFunction')assert.deepEqual(patch.template.Resources[id],value);
 return{inventory,profile,patch};
}
function approvedPlan(baseline:any,summary:any,readback:any){
 // Normalize source inputs BEFORE recomputing nested hashes. Never deploy the
 // zero-account preview or text-replace accounts inside already-hashed profiles.
 const normalize=(v:any)=>JSON.parse(JSON.stringify(v).replaceAll(account,'000000000000')),
 p0=plan(normalize(baseline),normalize(summary),normalize(readback),'000000000000'),review=load(preview+'/review.json');
 assert.equal(hash(p0.inventory),review.files['inventory.preview.json']);assert.equal(hash(p0.profile),review.files['profile.preview.json']);
 assert.equal(hash(p0.patch.template),review.files['execution-template.preview.json'],'deviates from approved preview');
 return plan(baseline,summary,readback,account);
}
function freshGate(){
 assert.match(gateFolder,/^adaptive-host-release-preflight-[a-f0-9-]{36}$/);const gate=load(gateFolder+'/complete.json');
 for(const [folder,key]of [[gateFolder,'at'],[gate.baseline,'completedAt'],[gate.rights,'at']]){
  const age=Date.now()-Date.parse(load(folder+'/complete.json')[key]);assert(age>=0&&age<1800000,'refresh approved read-only gate');
 }
 assert(gate.approvedCampaignNamesUnused);assert.equal(gate.awsWrites,0);return gate;
}
function liveGuard(gate:any,env?:NodeJS.ProcessEnv){
 let execution:any;const inventories:Record<string,any[]>={};
 for(const [name,label,count]of [[stack,'ExecutionPlane',117],[controlStack,'ControlPlane',97]] as const){
  const s=cli(['cloudformation','describe-stacks','--stack-name',name],env).Stacks[0];assert.equal(s.StackStatus,'UPDATE_COMPLETE');
  assert.deepEqual(template(name,env),load(gate.baseline+'/'+label+'-template.json'),'live template drift');
  const r=cli(['cloudformation','list-stack-resources','--stack-name',name],env);assert(!r.NextToken);assert.equal(r.StackResourceSummaries.length,count);
  inventories[name]=r.StackResourceSummaries;
  for(const old of load(gate.baseline+'/'+label+'-resources.json'))assert.equal(r.StackResourceSummaries.find((x:any)=>x.LogicalResourceId===old.LogicalResourceId)?.PhysicalResourceId,old.PhysicalResourceId);
  if(name===stack)execution=s;
 }
 for(const status of ['RUNNING','PENDING'])assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns.length,0,'active tasks');
 const flows=Object.values(inventories).flat().filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachine');assert.equal(flows.length,7);
 for(const f of flows)assert.equal(cli(['stepfunctions','list-executions','--state-machine-arn',f.PhysicalResourceId,'--status-filter','RUNNING']).executions.length,0,'active workflow');
 return{execution,inventories};
}
function repoGuard(gate:any){
 const repo=cli(['ecr','describe-repositories','--repository-names','adaptive-rho-dev-workers']).repositories;
 assert.equal(repo.length,1);assert.equal(repo[0].imageTagMutability,'IMMUTABLE');assert.equal(repo[0].imageTagMutabilityExclusionFilters?.length??0,0);
 assert.deepEqual(JSON.parse(cli(['ecr','get-repository-policy','--repository-name','adaptive-rho-dev-workers']).policyText),
  JSON.parse(load(gate.rights+'/repository-policy.json').policyText),'ECR policy drift');
 return repo[0];
}
async function verifyImage(){
 const detail=cli(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageTag='+pin.tag]).imageDetails;
 assert.equal(detail.length,1);assert.equal(detail[0].imageDigest,pin.index);
 const manifest=(digest:string)=>{const v=cli(['ecr','batch-get-image','--repository-name','adaptive-rho-dev-workers','--image-ids','imageDigest='+digest]);
  assert.equal(v.failures.length,0);assert.equal(v.images.length,1);assert.equal(v.images[0].imageId.imageDigest,digest);return v.images[0].imageManifest;};
 const proof=inspectAdaptiveHostReleaseManifest(manifest(pin.index),manifest(pin.platform));
 // Authenticated read of the exact referenced config blob. Credentials and any
 // presigned redirect remain memory-only; never forward auth to a redirect host.
 const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`;
 let password=command('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']).trim();
 try{
  operation='ecr-registry:GET-config-blob';
  let response=await fetch(`https://${registry}/v2/adaptive-rho-dev-workers/blobs/${pin.config}`,{
   headers:{Authorization:'Basic '+Buffer.from('AWS:'+password).toString('base64')},redirect:'manual',signal:AbortSignal.timeout(30000)});
  if(response.status===307||response.status===302){const url=new URL(response.headers.get('location')!);
   assert.equal(url.protocol,'https:');assert(!url.username&&!url.password);
   assert(url.hostname.endsWith('.s3.us-east-1.amazonaws.com')||url.hostname.endsWith('.s3.amazonaws.com'),'unexpected ECR blob redirect');
   response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
  }
  assert.equal(response.status,200,'ECR config read failed (no retry): HTTP '+response.status);
  const raw=Buffer.from(await response.arrayBuffer());assert(raw.length<1e6);assert.equal(contentHash(raw),pin.config);
  const config=JSON.parse(raw.toString());assert.equal(config.os,'linux');assert.equal(config.architecture,'amd64');assert.equal(config.config.User,'65532:65532');
  return{at:new Date().toISOString(),tag:pin.tag,...proof,configBytes:raw.length,rawConfigHashVerified:true,deployed:false};
 }finally{password='';}
}
async function main(){
 assert(['local','publish','prepare','review'].includes(mode));assert.equal(process.argv.length,mode==='local'?3:4);
 mkdirSync(dir,{recursive:true});localPins();
 if(mode==='local'){
  account='000000000000';const p=approvedPlan(load('adaptive-foundation-release-20260917/template.redacted.json'),
   load('adaptive-baseline-ef890666-29fe-4c5e-ad0e-9c32170411ad/ExecutionPlane-summary.json'),load('adaptive-foundation-release-20260917/verified.json').readback);
  save('local-review-'+randomUUID(),{at:new Date().toISOString(),awsCalls:0,templateHash:hash(p.patch.template),sourcePinsMatched:true});
  console.log(JSON.stringify({localPass:true,awsCalls:0,added:p.patch.added,modified:p.patch.modified}));return;
 }
 const identity=cli(['sts','get-caller-identity']);account=identity.Account;assert.match(account,/^\d{12}$/);
 assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const gate=freshGate();
 if(mode==='publish'){
  liveGuard(gate);const repo=repoGuard(gate),actions=['ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage','ecr:BatchGetImage','ecr:GetDownloadUrlForLayer'];
  const sim=cli(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,
   '--action-names',...actions,'--resource-arns',repo.repositoryArn,'--context-entries',JSON.stringify([{ContextKeyName:'aws:RequestedRegion',ContextKeyType:'string',ContextKeyValues:['us-east-1']}])]);
  save('image-permission-simulation-'+randomUUID(),sim);
  assert(!sim.IsTruncated);assert.equal(sim.EvaluationResults.length,actions.length);
  const missing=sim.EvaluationResults.filter((v:any)=>v.EvalDecision!=='allowed');
  assert.equal(missing.length,0,'image permission simulation not allowed: '+JSON.stringify(missing.map((v:any)=>({action:v.EvalActionName,decision:v.EvalDecision,missingContext:v.MissingContextValues}))));
  // Docker Desktop's tag lookup can fail for this locally stored OCI index;
  // inspect the approved immutable ID and still require its exact approved tag.
  const local=JSON.parse(command('docker',['image','inspect',pin.index]))[0];assert.equal(local.Id,pin.index);
  assert(local.RepoTags?.includes(pin.local),'pinned image lacks its approved local tag');
  assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Config.User,'65532:65532');
  const found=cli(['ecr','list-images','--repository-name','adaptive-rho-dev-workers']).imageIds.filter((v:any)=>v.imageTag===pin.tag);assert(found.length<=1);
  save('publication-preflight-'+randomUUID(),{at:new Date().toISOString(),gateFolder,sim,image:pin});
  if(found.length)assert.equal(found[0].imageDigest,pin.index,'existing tag differs; never overwrite');
  else{
   assert(!existsSync(join(dir,'push-intent.json')),'uncertain push: read-only reconciliation required');
   assert.equal(JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8')).credsStore,'desktop');
   const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,target=registry+'/adaptive-rho-dev-workers:'+pin.tag;
   let password=command('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
   try{command('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
   command('docker',['tag',pin.index,target]);save('push-intent',{at:new Date().toISOString(),pin});operation='docker:push';
   console.log(JSON.stringify({pushing:true,tag:pin.tag}));
   await promisify(execFile)('docker',['push',target],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:16e6});
   save('push-ack',{at:new Date().toISOString(),tag:pin.tag,exitCode:0});
  }
  const receipt=await verifyImage();save('image-verified-'+randomUUID(),receipt);console.log(JSON.stringify({imageVerified:true,...receipt}));return;
 }
 const env=envFor(assume('deploy-role'));
 if(mode==='review'){
  const scope=load('adaptive-host-release-20260917/scope.json'),target=load('adaptive-host-release-20260917/template.redacted.json');assert.equal(hash(target),scope.templateHash);
  const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name],env);save('change-set-'+randomUUID(),cs);
  if(['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(cs.Status)){console.log(JSON.stringify({status:cs.Status}));return;}
  assert.equal(cs.StackName,stack);assert.equal(cs.ChangeSetName,scope.name);
  const review=reviewAdaptiveHostReleaseChangeSet(cs,target);assert.deepEqual(template(stack,env,scope.name),target);liveGuard(gate,env);
  save('review-'+randomUUID(),{at:new Date().toISOString(),scope,review,proposedTemplateMatches:true,executed:false});
  console.log(JSON.stringify({reviewPassed:true,name:scope.name,...review}));return;
 }
 assert(!existsSync(join(dir,'scope.json')),'prepare already attempted: reconcile; never replay');
 const state=liveGuard(gate,env);repoGuard(gate);const image=await verifyImage();
 const baseline=load(gate.baseline+'/ExecutionPlane-template.json'),p=approvedPlan(baseline,state.execution,gate.readback),target=p.patch.template,
 name='step14b-adaptive-host-'+randomUUID().replaceAll('-',''),body=Buffer.from(JSON.stringify(target)),
 key=`adaptive-host-release/${hash(target).slice(7)}-${randomUUID()}.json`,
 scope={at:new Date().toISOString(),name,key,baselineHash:hash(baseline),templateHash:hash(target),gateFolder,
  resourcesBefore:117,resourcesAfter:130,added:p.patch.added,modified:p.patch.modified,removed:[],executeAuthorized:false};
 assert(body.length<1e6);assert.equal(state.execution.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 save('scope',scope);save('template.redacted',target);save('inventory.redacted',p.inventory);save('profile.redacted',p.profile);save('verified-image-before-prepare',image);
 const c=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},
  credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}}),bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  save('upload-intent',{at:new Date().toISOString(),key,hash:scope.templateHash,bytes:body.length});operation='s3:PutObject';
  const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,
   ContentType:'application/json',ChecksumSHA256:Buffer.from(scope.templateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');
  save('upload-ack',{at:new Date().toISOString(),key,version:put.VersionId});operation='s3:GetObjectVersion';
  const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));
  assert.equal(get.VersionId,put.VersionId);assert.equal(get.ContentLength,body.length);assert.equal(contentHash(await get.Body!.transformToByteArray()),scope.templateHash);
  save('upload-verified',{key,version:put.VersionId,hash:scope.templateHash});assert.equal(hash(template(stack,env)),scope.baselineHash);
  save('create-intent',{at:new Date().toISOString(),name,templateHash:scope.templateHash});
  const result=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE',
   '--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId)}`,
   '--role-arn',state.execution.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
   '--parameters',...state.execution.Parameters.map((v:any)=>`ParameterKey=${v.ParameterKey},UsePreviousValue=true`)],env);
  save('create-ack',result);console.log(JSON.stringify({created:true,name,executed:false}));
 }finally{s3.destroy();}
}
main().catch((e:any)=>{const failure={at:new Date().toISOString(),mode,operation,calls,error:e?.stderr?.toString()||e.message,stopped:true};
 if(existsSync(dir))save('STOPPED-'+mode+'-'+randomUUID(),failure);console.error(scrub(failure));process.exitCode=1;});
