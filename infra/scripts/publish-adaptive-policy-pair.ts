/** ADAPTIVE-PAIRED-RUNTIME-PUBLISH, user approved2026-09-17.
 * ONLY two frozen immutable ECR tags. No deployment, IAM writes or invocation.
 * Local checks precede credential use. First error stops; uncertain pushes
 * require read-only reconciliation, not a new automatic publishing attempt. */
import assert from 'node:assert/strict';import {execFileSync,execFile} from 'node:child_process';import {promisify} from 'node:util';
import {readFileSync,mkdirSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';import {homedir} from 'node:os';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';import {inspectAdaptivePublishedImage} from '../lib/adaptive-runtime-renewal.js';
import {pairedRuntimeInventory,pairedRuntimeInventoryHash,pairedImageDisposition,assertImmutablePairRepository,assertPairPolicySimulation} from './support/adaptive-pair-publication.js';
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),inventoryDir=join(art,pairedRuntimeInventory),
 dir=join(art,'adaptive-paired-runtime-publication-20260917'),runDir=join(dir,'readback-'+randomUUID()),repo='adaptive-rho-dev-workers';
let account='',operation='local',calls=0;
const [mode,baseline,...extra]=process.argv.slice(2),allowed=new Set(['sts:get-caller-identity','ecr:describe-repositories','ecr:get-repository-policy',
 'ecr:list-images','ecr:describe-images','ecr:batch-get-image','iam:simulate-principal-policy','cloudformation:describe-stacks','cloudformation:get-template',
 'ecs:list-tasks','stepfunctions:list-executions']);
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replace(/\b[0-9]{12}\b/g,'<ACCOUNT_ID>');
function save(name:string,value:unknown,persistent=false){const file=join(persistent?dir:runDir,name+'.json'),fd=openSync(file,'wx',0o600);
 try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function load(file:string){return JSON.parse(readFileSync(file,'utf8').replaceAll('<ACCOUNT_ID>',account||'<ACCOUNT_ID>'));}
function run(bin:string,args:string[],input?:string){operation=bin+':'+args.slice(0,2).join(':');
 return execFileSync(bin,args,{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['pipe','pipe','pipe'],input,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});}
function aws(args:string[]){assert(allowed.has(args.slice(0,2).join(':')),'unapproved API');assert(++calls<=100,'read-call bound');
 return JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));}
function verifyLocal(){
 const raw=readFileSync(join(inventoryDir,'review.json'));assert.equal(contentHash(raw),pairedRuntimeInventoryHash);const v=JSON.parse(raw.toString());
 assert.equal(v.status,'PASS_LOCAL_PAIRED_PUBLICATION_AND_WORKER_PROJECTION');assert.deepEqual(Object.keys(v.pins).sort(),['host','worker']);
 assert.equal(contentHash(readFileSync(join(root,'configs/adaptive-technical-envelope.json'))),v.technicalEnvelopeHash);
 for(const [kind,p]of Object.entries<any>(v.pins)){
  assert.match(p.folder,new RegExp('^adaptive-'+kind+'-package-[a-f0-9]{32}$'));assert.match(p.qa,/^verification-[0-9]+\/verification.json$/);
  const folder=join(art,p.folder),packageRaw=readFileSync(join(folder,'package.json')),qaRaw=readFileSync(join(folder,p.qa));
  assert.equal(contentHash(packageRaw),p.packageHash);assert.equal(contentHash(qaRaw),p.qaHash);const pack=JSON.parse(packageRaw.toString()),qa=JSON.parse(qaRaw.toString());
  assert.equal(qa.awsCalls,0);assert.equal(qa.imageId,p.platformDigest);assert.equal(qa.packageHash??qa.workerPackageHash,p.packageHash);
  assert.equal(qa.status,kind==='host'?'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE':'PASS_LOCAL_PAIRED_WORKER_RUNTIME');
  for(const [name,pin]of Object.entries(pack.hashes))assert.equal(contentHash(readFileSync(join(folder,name))),pin);
  for(const [name,pin]of Object.entries(pack.controllerPins??pack.pins))assert.equal(contentHash(readFileSync(join(folder,kind==='host'?'controller':'worker',name))),pin);
  for(const [name,pin]of Object.entries(qa.sourcePins??{}))assert.equal(contentHash(readFileSync(join(root,name))),pin,'QA source drift: '+name);
  inspectAdaptivePublishedImage(readFileSync(join(inventoryDir,kind+'-manifest.json'),'utf8'),{platformDigest:p.platformDigest,configDigest:p.configDigest});
  const local=JSON.parse(run('docker',['image','inspect',p.tag]))[0];assert.equal(local.Id,p.platformDigest);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Config.User,'65532:65532');
 }
 const hp=load(join(art,v.pins.host.folder,'package.json')),wp=load(join(art,v.pins.worker.folder,'package.json'));
 assert.equal(hp.controllerPins['AdaptiveRho.Parallel.dll'],wp.pins['AdaptiveRho.Parallel.dll']);
 const wq=load(join(art,v.pins.worker.folder,v.pins.worker.qa));assert.equal(wq.hostPackageHash,v.pins.host.packageHash);
 return v;
}
function verifyIdleAndTemplates(label:string){
 const b=join(art,baseline),complete=load(join(b,'complete.json')),age=Date.now()-Date.parse(complete.completedAt);
 assert(age>=0&&age<1800000,'fresh baseline required');assert.equal(complete.readOnly,true);assert.equal(complete.inspectedClusterIdle,true);assert.equal(complete.inspectedWorkflowsIdle,true);
 for(const suffix of ['ExecutionPlane','ControlPlane']){const name='AdaptiveRhoPlatform-dev-'+suffix,s=aws(['cloudformation','describe-stacks','--stack-name',name]).Stacks;
  assert.equal(s.length,1);assert(['CREATE_COMPLETE','UPDATE_COMPLETE'].includes(s[0].StackStatus));
  const response=aws(['cloudformation','get-template','--stack-name',name,'--template-stage','Original']),template=typeof response.TemplateBody==='string'?JSON.parse(response.TemplateBody):response.TemplateBody;
  assert.equal(contentHash(Buffer.from(JSON.stringify(template))).slice(7),load(join(b,suffix+'-live-template-hash.json')).sha256,'template drift');
 }
 for(const state of ['RUNNING','PENDING']){const v=aws(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',state]);assert.equal(v.taskArns.length,0);assert(!v.nextToken);}
 const workflows=['ExecutionPlane','ControlPlane'].flatMap(s=>load(join(b,s+'-resources.json'))).filter((x:any)=>x.ResourceType==='AWS::StepFunctions::StateMachine');
 for(const w of workflows){assert(w.PhysicalResourceId.startsWith(`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-`));
  const v=aws(['stepfunctions','list-executions','--state-machine-arn',w.PhysicalResourceId,'--status-filter','RUNNING']);assert.equal(v.executions.length,0);assert(!v.nextToken);}
 save(label,{at:new Date().toISOString(),stacksUnchanged:true,clusterIdle:true,knownWorkflowsIdle:workflows.length,atomicSnapshot:false});
}
function repository(){const r=aws(['ecr','describe-repositories','--repository-names',repo]).repositories;assert.equal(r.length,1);assertImmutablePairRepository(r[0],account);return r[0];}
function existing(){const v=aws(['ecr','list-images','--repository-name',repo,'--max-results','1000','--no-paginate']);assert(!v.nextToken,'image inventory paginated');return v.imageIds;}
function verifyImage(kind:string,p:any){
 const d=aws(['ecr','describe-images','--repository-name',repo,'--image-ids','imageTag='+p.publicationTag]).imageDetails;
 assert.equal(d.length,1);assert.equal(d[0].registryId,account);assert.equal(d[0].repositoryName,repo);assert.equal(d[0].imageDigest,p.platformDigest);assert(d[0].imageTags.includes(p.publicationTag));
 const value=aws(['ecr','batch-get-image','--repository-name',repo,'--image-ids','imageDigest='+p.platformDigest]);
 assert.equal(value.failures.length,0);assert.equal(value.images.length,1);const image=value.images[0];assert.equal(image.registryId,account);assert.equal(image.repositoryName,repo);assert.equal(image.imageId.imageDigest,p.platformDigest);
 assert.equal(image.imageManifest,readFileSync(join(inventoryDir,kind+'-manifest.json'),'utf8'),'ECR bytes differ from local manifest');
 const verified=inspectAdaptivePublishedImage(image.imageManifest,{platformDigest:p.platformDigest,configDigest:p.configDigest});
 save(kind+'-verified',{at:new Date().toISOString(),tag:p.publicationTag,...verified,detail:d[0],manifest:image.imageManifest,deployed:false});
 console.log(JSON.stringify({kind,tag:p.publicationTag,...verified,verified:true}));return verified;
}
async function main(){
 assert.equal(extra.length,0);assert(['local','preflight','publish','verify'].includes(mode));assert.match(baseline,/^adaptive-baseline-[a-f0-9-]{36}$/);
 mkdirSync(runDir,{recursive:true});console.log(JSON.stringify({runDir,mode}));const inventory=verifyLocal();save('local',{inventoryHash:pairedRuntimeInventoryHash,pins:inventory.pins});
 if(mode==='local'){save('complete',{localOnly:true,awsCalls:0,images:2});return;}
 const identity=aws(['sts','get-caller-identity']);account=identity.Account;assert.match(account,/^[0-9]{12}$/);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',identity);
 verifyIdleAndTemplates('before');const r=repository(),policy=aws(['ecr','get-repository-policy','--repository-name',repo]);
 assert.equal(policy.registryId,account);assert.equal(policy.repositoryName,repo);const policyDocument=JSON.parse(policy.policyText);
 assert(Array.isArray(policyDocument.Statement));assert(!policyDocument.Statement.some((s:any)=>s.Effect==='Deny'),'repository deny requires review');save('repository',{repository:r,policy:policyDocument});
 const contexts=JSON.stringify([{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'}]);
 const role=`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,actions=['ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'];
 const sim=aws(['iam','simulate-principal-policy','--policy-source-arn',role,'--action-names',...actions,'--resource-arns',r.repositoryArn,'--context-entries',contexts]);save('publish-rights',sim);assertPairPolicySimulation(sim,actions);
 const auth=aws(['iam','simulate-principal-policy','--policy-source-arn',role,'--action-names','ecr:GetAuthorizationToken','--resource-arns','*','--context-entries',contexts]);save('auth-rights',auth);assertPairPolicySimulation(auth,['ecr:GetAuthorizationToken']);
 const ids=existing(),dispositions=Object.fromEntries(Object.entries<any>(inventory.pins).map(([kind,p])=>[kind,pairedImageDisposition(ids,p.publicationTag,p.platformDigest,existsSync(join(dir,kind+'-push-intent.json')),mode as any)]));
 save('preflight',{at:new Date().toISOString(),baseline,dispositions,simulationsAllowed:true,policyWrites:0});
 if(mode==='preflight'){save('complete',{preflightPassed:true,calls,dispositions,awsWrites:0});return;}
 for(const [kind,p]of Object.entries<any>(inventory.pins)){
  repository();const disposition=pairedImageDisposition(existing(),p.publicationTag,p.platformDigest,existsSync(join(dir,kind+'-push-intent.json')),mode as any);
  if(disposition==='push-once'){
   const age=Date.now()-Date.parse(load(join(art,baseline,'complete.json')).completedAt);assert(age>=0&&age<1800000);
   assert.equal(JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8')).credsStore,'desktop','protected Docker credential store required');
   const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,target=registry+'/'+repo+':'+p.publicationTag;
   let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
   try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
   run('docker',['tag',p.platformDigest,target]);save(kind+'-push-intent',{at:new Date().toISOString(),approval:'ADAPTIVE-PAIRED-RUNTIME-PUBLISH',inventoryHash:pairedRuntimeInventoryHash,baseline,...p},true);
   operation='docker:push:'+kind;console.log(JSON.stringify({kind,pushing:true,tag:p.publicationTag}));
   await promisify(execFile)('docker',['push',target],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:16e6});
   save(kind+'-push-ack',{at:new Date().toISOString(),tag:p.publicationTag,exitCode:0},true);
  }
  verifyImage(kind,p);
 }
 verifyIdleAndTemplates('after');save('complete',{at:new Date().toISOString(),approval:'ADAPTIVE-PAIRED-RUNTIME-PUBLISH',imagesVerified:2,calls,overwrites:0,
  deployment:false,iamChanges:false,changeSets:false,invocations:false,funding:false,experiments:false});console.log(JSON.stringify({runDir,imagesVerified:2,complete:true}));
}
main().catch((e:any)=>{mkdirSync(runDir,{recursive:true});const error=e?.stderr?.toString()||e?.message||'unknown',failure={at:new Date().toISOString(),operation,error,calls,stopped:true,noAutomaticRetry:true};
 save('STOPPED',failure);console.error(scrub(failure));process.exitCode=1;});
