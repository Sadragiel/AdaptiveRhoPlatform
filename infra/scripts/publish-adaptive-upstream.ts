/** ADAPTIVE-UPSTREAM-PUBLISH only. The ten objects and single image are frozen
 * by the approved packet. No deploy, IAM, registry, funding or runtime APIs.
 * Durable intent before each write; no automatic retry after uncertain writes.
 * S3 uses conditional create; ECR must have immutable tags without exclusions. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,GetBucketEncryptionCommand,ListObjectsV2Command,HeadObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertImageRuntimeConfigEquivalent} from '../lib/image-config-equivalence.js';
import {inspectAdaptiveConfiguredHosts,adaptiveReleaseHosts} from '../lib/adaptive-host-release-template.js';
import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {inspectPublicationEncryption} from './support/publication-encryption.js';
import {conditionalPutArguments,inspectReconciledPublicationRetry} from './support/conditional-publication.js';

const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),[mode,gate,...extra]=process.argv.slice(2);
const dir=join(artifacts,'adaptive-upstream-publication-20260917'),runId=randomUUID(),runDir=join(dir,'readback-'+runId);
const packet='adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03',repo='adaptive-rho-dev-workers';
let account='',operation='local',calls=0,request:unknown,writeGate=false;
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
const load=(p:string)=>JSON.parse(readFileSync(join(artifacts,p),'utf8').replaceAll('<ACCOUNT_ID>',account||'<ACCOUNT_ID>'));
function save(name:string,value:unknown,journal=false){const fd=openSync(join(journal?dir:runDir,name+'.json'),'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function run(bin:string,args:string[],input?:string,timeout=30000){
 operation=bin+':'+args.slice(0,2).join(':');request=args;
 return execFileSync(bin,args,{encoding:'utf8',input,timeout,windowsHide:true,maxBuffer:16e6,stdio:['pipe','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
}
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources',
 'ecs:list-tasks','ecs:describe-task-definition','stepfunctions:list-executions','stepfunctions:describe-state-machine',
 'lambda:get-function','lambda:get-function-concurrency','lambda:get-alias','lambda:get-function-url-config',
 'iam:list-role-policies','iam:get-role-policy','iam:list-attached-role-policies',
 'dynamodb:get-item','dynamodb:query','ecr:describe-repositories','ecr:list-images','ecr:describe-images','ecr:batch-get-image']);
function aws(args:string[]){assert(allowed.has(args.slice(0,2).join(':')));assert(++calls<=180);return JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));}
const fn=(name:string,q?:string)=>aws(['lambda','get-function','--function-name',name,...(q?['--qualifier',q]:[]),
 '--query','{Configuration:Configuration,Concurrency:Concurrency,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']);
function ageCheck(at:string){const age=Date.now()-Date.parse(at);assert(age>=0&&age<1800000,'fresh preflight required');}

type Item={name:string;kind:'setting'|'zip';file:string;key:string;bytes:number;sha256:string;bucket:string;body:Buffer};
let artifact:S3Client|undefined,assets:S3Client|undefined;
async function main(){
 assert.equal(extra.length,0);assert(['local','preflight','publish','verify'].includes(mode));assert.match(gate,/^adaptive-upstream-publication-preflight-[a-f0-9-]{36}$/);
 mkdirSync(runDir,{recursive:true});console.log(JSON.stringify({directory:dir,runId,mode}));
 const pins=load(gate+'/local-pins.json'),proof=load(gate+'/complete.json'),image=load(packet+'/image-local-verified.json'),m=load(packet+'/manifest.json');
 assert(proof.allAllowed);assert.equal(proof.denied.length,0);assert.equal(pins.objects.length,10);
 assert.equal(image.manifestDigest,'sha256:ac673a8075167f3acb07ada0a80f2664d29c658d68f3640dd3fd0251231a8548');
 assert.equal(image.configDigest,'sha256:c369a68b8a99b270c804c152605bc8f019c4f89c4124820c98c55727817091fd');
 assert.equal(m.imageTag,'step14b-'+packet);assert.equal(m.campaign,'v2-adaptive-acceptance-20260917');
 assert.deepEqual(pins.image,image);assert.equal(contentHash(readFileSync(join(artifacts,packet,'package/validator-scope.json'))),image.scopeHash);
 const pinnedPolicy=load(gate+'/current-settings-publication-policy.json').PolicyVersion;
 const expectedPolicy=JSON.parse(readFileSync(join(root,'docs/aws/step14b-adaptive-upstream-settings-publication-policy.proposed.json'),'utf8'));
 assert(pinnedPolicy.IsDefaultVersion);assert.deepEqual(pinnedPolicy.Document,expectedPolicy);
 for(const i of pins.objects){const b=readFileSync(join(artifacts,i.file));assert.equal(b.length,i.bytes);assert.equal(contentHash(b),i.sha256);assert(!i.file.includes('..'));}
 assert.equal(new Set(pins.objects.map((i:any)=>i.key)).size,10);
 assert.deepEqual(pins.objects.filter((i:any)=>i.kind==='setting').map((i:any)=>i.key),m.settings.map((i:any)=>i.key));
 assert.deepEqual(pins.objects.filter((i:any)=>i.kind==='zip').map((i:any)=>i.sha256),[
  'sha256:52a58a072ecde86fe74b0ca185eb9fb6cb5b1d7164510daa95d0100f54c2586a','sha256:2c8cb2777a252addf8d6c8c337f4662bdf5b59376f82f56fb408cd9c2319b169','sha256:7e81e87f920310cab5f4be76cf9790b84c217e3e51ef74c1052db462de976e7a']);
 if(mode==='local'){save('local',{frozenPinsMatch:true,objects:10,images:1,awsCalls:0});console.log('Publication local scope PASS; AWS calls0');return;}
 ageCheck(proof.at);ageCheck(load(proof.baseline+'/complete.json').completedAt);
 // Resolve the approved content digest, not a mutable local tag. Check the
 // cache before spending time on cloud readback; never rebuild another image.
 const local=JSON.parse(run('docker',['image','inspect',image.manifestDigest]))[0],base=JSON.parse(run('docker',['image','inspect',m.baseDigest]))[0];
 assert.equal(local.Id,image.manifestDigest);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Config.User,'65532:65532');
 assertImageRuntimeConfigEquivalent(base.Config,local.Config);assert.deepEqual(local.RootFS.Layers.slice(0,-1),base.RootFS.Layers);assert.equal(local.RootFS.Layers.length,base.RootFS.Layers.length+1);
 save('local-image',{at:new Date().toISOString(),localId:local.Id,baseId:base.Id,unchangedRuntime:true,baseLayersPreserved:true});
 const identity=aws(['sts','get-caller-identity']);account=identity.Account;assert.match(account,/^\d{12}$/);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',identity);
 const inventories:Record<string,any[]>={},templates:Record<string,any>={};
 for(const plane of ['ExecutionPlane','ControlPlane']){
  const stack='AdaptiveRhoPlatform-dev-'+plane;
  assert.equal(aws(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
  const raw=aws(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;
  const t=typeof raw==='string'?JSON.parse(raw):raw;assert.deepEqual(t,load(proof.baseline+'/'+plane+'-template.json'));templates[plane]=t;
  const r=aws(['cloudformation','list-stack-resources','--stack-name',stack]);assert(!r.NextToken);inventories[plane]=r.StackResourceSummaries;
  assert.equal(inventories[plane].length,plane==='ExecutionPlane'?130:97);
  for(const old of load(proof.baseline+'/'+plane+'-resources.json'))assert.equal(inventories[plane].find(x=>x.LogicalResourceId===old.LogicalResourceId)?.PhysicalResourceId,old.PhysicalResourceId);
  save(plane+'-resources',inventories[plane]);
 }
 const all=Object.values(inventories).flat(),t=templates.ExecutionPlane;
 function idle(){
  for(const status of ['RUNNING','PENDING']){const r=aws(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);assert(!r.nextToken);assert.equal(r.taskArns.length,0,'active ECS task');}
  for(const f of all.filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachine')){
   const r=aws(['stepfunctions','list-executions','--state-machine-arn',f.PhysicalResourceId,'--status-filter','RUNNING']);assert(!r.nextToken);assert.equal(r.executions.length,0,'active workflow');
  }
 }
 function reservations(){
  const table='adaptive-rho-dev-control-metadata',r=aws(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify({pk:{S:'EXECUTION_GLOBAL'},sk:{S:'CAPACITY'}}),'--consistent-read']);
  assert.equal(r.Item?.active?.N,'0','active reservation');save('capacity-'+randomUUID(),r);
  for(const pk of ['SCIENTIFIC_CAMPAIGN#'+m.campaign,'ADAPTIVE_CAMPAIGN#adaptive-acceptance-20260917']){
   const v=aws(['dynamodb','query','--table-name',table,'--key-condition-expression','#pk = :pk','--expression-attribute-names',JSON.stringify({'#pk':'pk'}),
    '--expression-attribute-values',JSON.stringify({':pk':{S:pk}}),'--projection-expression','#pk','--consistent-read','--limit','1','--no-paginate']);
   assert.equal(v.Count,0,'campaign name already registered');assert(!v.LastEvaluatedKey);save('campaign-name-'+pk.split('#')[0]+'-'+randomUUID(),{pk,response:v});
  }
 }
 idle();reservations();console.log('Stable templates/resource IDs, idle workloads and empty campaign partitions PASS');
 const snap:any={};
 for(const kind of adaptiveReleaseHosts){
  const name='adaptive-rho-dev-adaptive-'+kind,stem='Adaptive'+kind[0].toUpperCase()+kind.slice(1);
  const version=all.find(r=>r.LogicalResourceId===stem+'OperationalVersion')?.PhysicalResourceId;assert(version);
  const live=fn(name),published=fn(version),concurrency=aws(['lambda','get-function-concurrency','--function-name',name]);
  assert.equal(live.Configuration.CodeSha256,published.Configuration.CodeSha256);assert.deepEqual(live.Configuration.Environment,published.Configuration.Environment);
  snap[kind]={function:published,concurrency};
  const names=aws(['iam','list-role-policies','--role-name',name]).PolicyNames,expected=t.Resources[stem+'Role'].Properties.Policies;
  assert.deepEqual([...names].sort(),expected.map((p:any)=>p.PolicyName).sort());assert.deepEqual(aws(['iam','list-attached-role-policies','--role-name',name]).AttachedPolicies,[]);
  for(const p of expected)assert.deepEqual(aws(['iam','get-role-policy','--role-name',name,'--policy-name',p.PolicyName]).PolicyDocument,p.PolicyDocument);
 }
 const checked=inspectAdaptiveConfiguredHosts(load('adaptive-host-release-20260917/profile.redacted.json'),adaptiveHostReleasePin.platform,snap);
 assert.deepEqual(checked,load('adaptive-retained-host-release-20260917/verified.json').readback);save('configured-hosts',{snap,checked});
 const oldGateway=load('adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0/foundation-snapshot.json');
 const alias=aws(['lambda','get-alias','--function-name','adaptive-rho-dev-adaptive-gateway','--name','worker-ingress']);assert.deepEqual(alias,oldGateway.alias);
 const url=aws(['lambda','get-function-url-config','--function-name','adaptive-rho-dev-adaptive-gateway','--qualifier','worker-ingress']);assert.deepEqual(url,oldGateway.url);
 assert.equal(fn('adaptive-rho-dev-adaptive-gateway',alias.FunctionVersion).Configuration.CodeSha256,oldGateway.version.Configuration.CodeSha256);
 assert.deepEqual(aws(['ecs','describe-task-definition','--task-definition',oldGateway.task.taskDefinitionArn]).taskDefinition,oldGateway.task);
 for(const operation of ['list-role-policies','list-attached-role-policies']){const r=aws(['iam',operation,'--role-name','adaptive-rho-dev-adaptive-worker']);assert.deepEqual(operation==='list-role-policies'?r.PolicyNames:r.AttachedPolicies,[]);}
 save('foundation',{alias,url,taskArn:oldGateway.task.taskDefinitionArn,workerRoleStillEmpty:true});
 for(const kind of ['Controller','Observer','Dispatcher','Validator','Finalizer']){
  const p=t.Resources['ScientificV2'+kind+'Function'].Properties;
  const v=fn(p.FunctionName),c=v.Configuration;assert.equal(c.State,'Active');assert.equal(c.LastUpdateStatus,'Successful');
  assert.equal(v.Concurrency?.ReservedConcurrentExecutions,p.ReservedConcurrentExecutions);assert.deepEqual(c.Environment?.Variables,p.Environment?.Variables);
  if(p.Code.ImageUri)assert.equal(v.Code.ResolvedImageUri,p.Code.ImageUri);
  else {const sha=/([a-f0-9]{64})\.zip$/.exec(p.Code.S3Key)?.[1];assert(sha);assert.equal(c.CodeSha256,Buffer.from(sha,'hex').toString('base64'));}
  const id='ScientificV2Renewal'+kind+'Version74484543a86f468d9a9264ac4884a266',arn=all.find(r=>r.LogicalResourceId===id)?.PhysicalResourceId;assert(arn);
  const version=fn(arn);assert.equal(version.Configuration.CodeSha256,c.CodeSha256);assert.deepEqual(version.Configuration.Environment,c.Environment);save('scientific-'+kind,{latest:v,published:version});
 }
 for(const f of all.filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachine'&&r.LogicalResourceId.startsWith('ScientificV2'))){
  const p=Object.values(templates).map(x=>x.Resources[f.LogicalResourceId]?.Properties).find(Boolean),v=aws(['stepfunctions','describe-state-machine','--state-machine-arn',f.PhysicalResourceId]);
  assert.equal(v.status,'ACTIVE');assert.equal(v.type,'STANDARD');if(p.Definition)assert.deepEqual(JSON.parse(v.definition),p.Definition);save(f.LogicalResourceId,v);
 }
 // Current published workflow versions, not max-version+1 predictions.
 for(const f of all.filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachineVersion')){
  const v=aws(['stepfunctions','describe-state-machine','--state-machine-arn',f.PhysicalResourceId]);assert.equal(v.status,'ACTIVE');save('version-'+f.LogicalResourceId,v);
 }
 console.log('Configured hosts disabled; foundation bindings and scientific versions unchanged');
 const repository=aws(['ecr','describe-repositories','--repository-names',repo]).repositories;assert.equal(repository.length,1);assert.equal(repository[0].imageTagMutability,'IMMUTABLE');assert.equal(repository[0].imageTagMutabilityExclusionFilters?.length??0,0);
 const images=aws(['ecr','list-images','--repository-name',repo]);assert(!images.nextToken);const foundImage=images.imageIds.filter((i:any)=>i.imageTag===m.imageTag);assert(foundImage.length<=1);
 if(foundImage.length)assert.equal(foundImage[0].imageDigest,image.manifestDigest);else assert(!existsSync(join(dir,'image-intent.json')),'uncertain image push; read-only reconcile required');
 save('ecr-local',{repository,foundImage,localId:local.Id,layersMatch:true});
 // No secrets are saved/logged. The pre-existing CDK publisher is used only
 // for CDK assets; the deployment credentials are used for dev settings.
 const creds=JSON.parse(run('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process']));
 const publisher=aws(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','adaptive-upstream-assets','--duration-seconds','900']).Credentials;
 const client=(c:any)=>new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
 artifact=client(creds);assets=client(publisher);
 const bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`,cdk=`cdk-hnb659fds-assets-${account}-us-east-1`;
 const items:Item[]=pins.objects.map((i:any)=>({...i,bucket:i.kind==='zip'?cdk:bucket,body:readFileSync(join(artifacts,i.file))}));
 const s3=(i:Item)=>i.kind==='zip'?assets!:artifact!;
 async function verifyObject(i:Item,version?:string){
  operation=version?'s3:GetObjectVersion':'s3:GetObject';request={bucket:i.bucket,key:i.key,version};
  // SDK object-body transfers failed with socket hang up in this environment.
  // AWS CLI is the same principal/API/immutable version, not an IAM fallback.
  const c=i.kind==='zip'?publisher:creds,file=join(runDir,i.name+'-download-'+randomUUID()+'.bin');assert(!existsSync(file));
  const v=JSON.parse(execFileSync('aws',['s3api','get-object','--bucket',i.bucket,'--key',i.key,...(version?['--version-id',version]:[]),
   '--expected-bucket-owner',account,'--region','us-east-1','--output','json','--no-cli-pager',file],
   {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:2e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1',AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken}}));
  assert(v.VersionId&&v.VersionId!=='null');if(version)assert.equal(v.VersionId,version);assert.equal(v.ContentLength,i.bytes);
  const bytes=readFileSync(file);assert.equal(bytes.length,i.bytes);assert.equal(contentHash(bytes),i.sha256);
  save(i.name+'-download-'+randomUUID(),{version_id:v.VersionId,file:file.slice(runDir.length+1),bytes:bytes.length,sha256:i.sha256});return v.VersionId as string;
 }
 for(const[c,b]of [[artifact,bucket],[assets,cdk]] as const){
  operation='s3:GetBucketVersioning';request={bucket:b};assert.equal((await c.send(new GetBucketVersioningCommand({Bucket:b,ExpectedBucketOwner:account}))).Status,'Enabled');
  operation='s3:GetEncryptionConfiguration';const encryption=await c.send(new GetBucketEncryptionCommand({Bucket:b,ExpectedBucketOwner:account}));
  save(b===bucket?'artifact-encryption':'cdk-encryption',encryption);inspectPublicationEncryption(b===bucket?'artifact':'cdk',encryption);
 }
 const versions=new Map<string,string|undefined>();
 for(const i of items){
  let version:string|undefined;
  if(i.kind==='zip'){
   operation='s3:GetObject HEAD';request={bucket:i.bucket,key:i.key};let head;
   try{head=await s3(i).send(new HeadObjectCommand({Bucket:i.bucket,Key:i.key,ExpectedBucketOwner:account}));}
   catch(e:any){if(e?.$metadata?.httpStatusCode!==404||!['NotFound','NoSuchKey'].includes(e.name))throw e;}
   if(head){assert(!head.DeleteMarker&&head.VersionId);version=await verifyObject(i,head.VersionId);}
  }else{
   operation='s3:ListBucket';request={bucket:i.bucket,prefix:i.key};const list=await s3(i).send(new ListObjectsV2Command({Bucket:i.bucket,Prefix:i.key,MaxKeys:10,ExpectedBucketOwner:account}));assert(!list.IsTruncated);
   if(list.Contents?.some(o=>o.Key===i.key)){version=await verifyObject(i);await verifyObject(i,version);}
  }
  if(!version&&existsSync(join(dir,i.name+'-intent.json'))){
   assert.equal(i.name,'generation','uncertain write: read-only reconciliation required');
   assert(!existsSync(join(dir,'generation-transport-retry-intent.json')),'bounded transport retry already used');
   inspectReconciledPublicationRetry(load('adaptive-upstream-publication-20260917/generation-intent.json'),
    load('adaptive-upstream-publication-20260917/generation-reconcile-b5c8c9ac-a6c3-4b5b-af5d-dcf0fd823a47.json'),
    load('adaptive-upstream-publication-20260917/readback-7bd4ad05-f0c5-480b-b83a-5381ec87034a/STOPPED.json'),Date.now());
  }
  const prior=join(dir,i.name+'-verified.json');if(existsSync(prior)){const r=JSON.parse(readFileSync(prior,'utf8'));assert.equal(r.version_id,version);assert.equal(r.sha256,i.sha256);}
  versions.set(i.name,version);
 }
 ageCheck(proof.at);idle();reservations();writeGate=true;
 save('preflight-complete',{at:new Date().toISOString(),gate,objects:items.map(i=>({name:i.name,key:i.key,version:versions.get(i.name)??null})),imagePresent:foundImage.length===1,calls,awsWrites:0});
 if(mode==='preflight'){console.log('Full publication preflight PASS; uploads0');return;}
 const verified=[];
 for(const i of items){
  let version=versions.get(i.name);
  if(!version){assert.equal(mode,'publish');assert(writeGate);
   const isRetry=existsSync(join(dir,i.name+'-intent.json'));
   save(i.name+(isRetry?'-transport-retry-intent':'-intent'),{at:new Date().toISOString(),runId,gate,key:i.key,sha256:i.sha256,bytes:i.bytes,transport:'aws-cli',conditionalCreate:true},true);
   operation='s3:PutObject';request={bucket:i.bucket,key:i.key};
   const c=i.kind==='zip'?publisher:creds;
   const ack=JSON.parse(execFileSync('aws',[...conditionalPutArguments(i,account,join(artifacts,i.file)),'--region','us-east-1','--output','json','--no-cli-pager'],
    {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:2e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1',AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken}}));
   assert(ack.VersionId&&ack.VersionId!=='null');version=ack.VersionId;save(i.name+'-ack',{at:new Date().toISOString(),version_id:version,key:i.key},true);
  }
  await verifyObject(i,version);
  const receipt={name:i.name,kind:i.kind,file:i.file,key:i.key,version_id:version,sha256:i.sha256,bytes:i.bytes,verifiedByExactVersionRead:true};
  if(!existsSync(join(dir,i.name+'-verified.json')))save(i.name+'-verified',receipt,true);verified.push(receipt);console.log('Verified S3: '+i.name);
 }
 const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,target=registry+'/'+repo+':'+m.imageTag;
 if(!foundImage.length){
  assert.equal(mode,'publish');assert(writeGate);const config=JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8'));assert.equal(config.credsStore,'desktop');
  let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
  try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
  run('docker',['tag',image.manifestDigest,target]);save('image-intent',{at:new Date().toISOString(),runId,tag:m.imageTag,manifestDigest:image.manifestDigest,configDigest:image.configDigest},true);
  console.log('Pushing the one approved immutable validator image');run('docker',['push',target],undefined,180000);save('image-ack',{at:new Date().toISOString(),pushExitCode:0},true);
 }
 const detail=aws(['ecr','describe-images','--repository-name',repo,'--image-ids','imageTag='+m.imageTag]).imageDetails;assert.equal(detail.length,1);assert.equal(detail[0].imageDigest,image.manifestDigest);
 const response=aws(['ecr','batch-get-image','--repository-name',repo,'--image-ids','imageDigest='+image.manifestDigest]);assert.equal(response.failures.length,0);assert.equal(response.images.length,1);
 const raw=response.images[0].imageManifest,manifest=JSON.parse(raw);assert.equal(contentHash(Buffer.from(raw)),image.manifestDigest);assert.equal(manifest.config.digest,image.configDigest);
 assert(['application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'].includes(manifest.mediaType));assert(!manifest.manifests);
 const imageReceipt={at:new Date().toISOString(),tag:m.imageTag,digest:image.manifestDigest,configDigest:image.configDigest,verifiedByEcrReadback:true};
 if(!existsSync(join(dir,'image-verified.json')))save('image-verified',imageReceipt,true);
 // Read-only post-checks; never turn a publication into deployment/activation.
 idle();reservations();
 for(const plane of ['ExecutionPlane','ControlPlane']){const stack='AdaptiveRhoPlatform-dev-'+plane;assert.equal(aws(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
  const raw=aws(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;assert.deepEqual(typeof raw==='string'?JSON.parse(raw):raw,templates[plane]);}
 for(const host of adaptiveReleaseHosts)assert.equal(aws(['lambda','get-function-concurrency','--function-name','adaptive-rho-dev-adaptive-'+host]).ReservedConcurrentExecutions,0);
 const complete={at:new Date().toISOString(),runId,gate,verified,image:imageReceipt,objects:10,images:1,overwrites:0,postIdle:true,stacksUnchanged:true,adaptiveHostsDisabled:true,deployed:false,funded:false,invoked:false};
 save('complete',complete);console.log(scrub(complete));
}
main().catch((e:any)=>{
 const sensitive=/export-credentials|get-login-password/.test(operation),error=sensitive?'Credential acquisition failed; output intentionally suppressed':(e.stderr?.toString()||e.message);
 const failure={at:new Date().toISOString(),operation,request:sensitive?undefined:request,calls,error,stopped:true,writeGate};
 if(existsSync(runDir))save('STOPPED',failure);console.error(scrub(failure));process.exitCode=1;
}).finally(()=>{artifact?.destroy();assets?.destroy();});
