/** ADAPTIVE-UPSTREAM-PUBLISH: local byte checks and read-only permission/budget
 * gate. No publication, alternate-role fallback, deployment or invocation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {inspectScientificBudgetEvidenceV2} from '../lib/scientific-budget-evidence-v2.js';
import {inspectIamSimulationRows} from './support/iam-simulation-rows.js';

const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),mode=process.argv[2],baseline=process.argv[3];
const directory=join(artifacts,'adaptive-upstream-publication-preflight-'+randomUUID());
const packet='adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03';
const configuration='41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e',campaign='v2-adaptive-acceptance-20260917';
const frozenSettings=[
 ['generation','generation',357,'54d9bb052d619277620b18643e0f29008e480a98af234e9996a34e067c26a19f'],
 ['evaluation','evaluation',400,'5ef3fc20664209f32748395c58c68faefe8d671e94b4d35815aa4996e7d61b2d'],
 ['training','training',426,'4a25f03ef3157bc5b2902407898cf9cf6963e19bec4840da63249b5aa30b4429'],
 ['selection','selection',669,'c023ac252a44da36554d23d9c2d5f2ba1e18166e0c84969a91c21cdbf5dce3e4'],
 ['reduction','reduction',204,'391c5d609104b66530eb7f6da714ef977bd4034490dbaba2d181939520149106'],
 ['execution','execution-0',301,'efa367e05ff44fd1bb1e218163cd6b49b0ede0c6d2777a457d93ae7047e3c22a'],
 ['execution','execution-1',301,'67fcc659119ac309e714fee3f5baada4a636b35c9afeac7f96d4b743eda066d1'],
] as const;
const frozenZips=[
 ['controller','upstream-controller-package-a98fd6dd8ed94c7d9e6999174026eda0',402779,'52a58a072ecde86fe74b0ca185eb9fb6cb5b1d7164510daa95d0100f54c2586a','controller'],
 ['observer','upstream-observer-package-3246c71f98c946acb7eb271800243e44',402778,'2c8cb2777a252addf8d6c8c337f4662bdf5b59376f82f56fb408cd9c2319b169','observer'],
 ['dispatcher','upstream-dispatcher-package-e5e1c794ccdd430faf0bdfbd94a7cba5',402776,'7e81e87f920310cab5f4be76cf9790b84c217e3e51ef74c1052db462de976e7a','launching-dispatcher'],
] as const;
let account='',operation='local',calls=0,request:string[]=[];
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
function save(n:string,v:unknown){const fd=openSync(join(directory,n+'.json'),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
const load=(p:string)=>JSON.parse(readFileSync(join(artifacts,p),'utf8').replaceAll('<ACCOUNT_ID>',account));
const allowed=new Set(['sts:get-caller-identity','budgets:describe-budget','iam:get-role','iam:list-attached-role-policies',
 'iam:list-role-policies','iam:get-role-policy','iam:get-policy','iam:get-policy-version','iam:simulate-principal-policy']);
function read(args:string[]){operation=args.slice(0,2).join(':');request=args;assert(allowed.has(operation));assert(++calls<=100);
 const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
  {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
 return JSON.parse(raw);
}
try{
 assert(['local','read'].includes(mode));assert.equal(process.argv.length,mode==='local'?3:4);
 mkdirSync(directory);console.log(JSON.stringify({directory,mode,awsWrites:0}));
 const manifest=load(packet+'/manifest.json'),image=load(packet+'/image-local-verified.json'),objects:any[]=[];
 assert.equal(manifest.campaign,campaign);assert.equal(manifest.configurationHash,'sha256:'+configuration);
 assert.equal(manifest.imageTag,'step14b-'+packet);assert.equal(manifest.settings.length,7);
 for(const[stage,name,bytes,sha]of frozenSettings){
  const file='settings/'+name+'.json',key=`jobs/v2/${stage}/${campaign}/${configuration}/settings/${sha}`;
  assert.deepEqual(manifest.settings.find((s:any)=>s.file===file),{stage,file,key,sha256:'sha256:'+sha,bytes,version_id:null});
  const body=readFileSync(join(artifacts,packet,file));assert.equal(body.length,bytes);assert.equal(contentHash(body),'sha256:'+sha);
  objects.push({name,kind:'setting',file:packet+'/'+file,key,bytes,sha256:'sha256:'+sha});
 }
 for(const[name,folder,bytes,sha,prefix]of frozenZips){
  const body=readFileSync(join(artifacts,folder,'build-1',name+'.zip'));
  assert.equal(body.length,bytes);assert.equal(contentHash(body),'sha256:'+sha);
  assert.deepEqual(body,readFileSync(join(artifacts,folder,'build-2',name+'.zip')));
  objects.push({name,kind:'zip',file:folder+'/build-1/'+name+'.zip',key:`scientific-v2/${prefix}/${sha}.zip`,bytes,sha256:'sha256:'+sha});
 }
 assert.equal(image.manifestDigest,'sha256:ac673a8075167f3acb07ada0a80f2664d29c658d68f3640dd3fd0251231a8548');
 assert.equal(image.configDigest,'sha256:c369a68b8a99b270c804c152605bc8f019c4f89c4124820c98c55727817091fd');
 assert.equal(image.scopeHash,'sha256:5b8ce19c247baef5b6b6b5dcdcc1b1a9043974178002af96a65a6d76ad689225');
 assert.equal(contentHash(readFileSync(join(artifacts,packet,'package/validator-scope.json'))),image.scopeHash);
 assert(image.runtimeConfigEquivalent&&image.baseLayersPreserved&&image.localSmoke.imports==='PASS');
 save('local-pins',{at:new Date().toISOString(),objects,image,awsWrites:0});
 if(mode==='local'){console.log('Frozen 3 ZIP/7 settings/image proof PASS; AWS calls0');}
 else{
  assert.match(baseline,/^adaptive-baseline-[a-f0-9-]{36}$/);
  const id=read(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',id);
  const saved=load(baseline+'/complete.json');const age=Date.now()-Date.parse(saved.completedAt);assert(age>=0&&age<1800000,'fresh baseline required');
  assert.deepEqual(load(baseline+'/ExecutionPlane-template.json'),load('adaptive-retained-host-release-20260917/template.redacted.json'),'ExecutionPlane template drift');
  assert.deepEqual(load(baseline+'/ControlPlane-template.json'),load('adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0/ControlPlane-template.json'),'ControlPlane template drift');
  assert.equal(load(baseline+'/ExecutionPlane-resources.json').length,130);assert.equal(load(baseline+'/ControlPlane-resources.json').length,97);
  const budgets=[];
  for(const[name,scope]of [['AdaptiveRhoPlatform-Monthly-20USD','account'],['adaptive-rho-dev-monthly-5usd','dev']]as const){
   const response=read(['budgets','describe-budget','--account-id',account,'--budget-name',name]);save('budget-'+scope,response);
   const validated=inspectScientificBudgetEvidenceV2(response,scope,Math.floor(Date.now()/1000),43200);budgets.push(validated);
   assert(validated.remainingReportedMicroUsd>0,'budget exhausted');assert(validated.forecastMicroUsd===null||validated.forecastMicroUsd<validated.limitMicroUsd,'budget forecast risk');
  }
  save('budget-summary',{at:new Date().toISOString(),budgets,combinedExperimentReservePass:false,publicationIsNotFunding:true});
  const role='AdaptiveRhoPlatformDeploymentRole';save('role',read(['iam','get-role','--role-name',role]));
  const attached=read(['iam','list-attached-role-policies','--role-name',role]);save('attachments',attached);
  const policy=attached.AttachedPolicies.find((p:any)=>p.PolicyName==='AdaptiveRhoPlatformCampaignRenewalPublication');
  if(policy){const meta=read(['iam','get-policy','--policy-arn',policy.PolicyArn]).Policy;
   save('current-settings-publication-policy',read(['iam','get-policy-version','--policy-arn',policy.PolicyArn,'--version-id',meta.DefaultVersionId]));}
  const simulations:any[]=[];
  function simulate(name:string,actions:string[],resources:string[],contexts:any[]=[],sourceRole=role){
   const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
    {ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'},...contexts];
   const result=read(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/${sourceRole}`,
    '--action-names',...actions,'--resource-arns',...resources,'--context-entries',JSON.stringify(context)]);
   const rows=inspectIamSimulationRows(result,actions,resources);
   save('permissions-'+name,{sourceRole,context,result,rows});simulations.push({name,rows});
   console.log(name+': '+rows.filter((r:any)=>r.decision==='allowed'&&!r.missing.length).length+'/'+rows.length+' allowed');
  }
  const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1`,repo=`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`;
  simulate('settings',['s3:GetObject','s3:GetObjectVersion','s3:PutObject'],objects.filter(i=>i.kind==='setting').map(i=>bucket+'/'+i.key),[{ContextKeyName:'s3:if-none-match',ContextKeyValues:['*'],ContextKeyType:'string'}]);
  for(const[i,item]of objects.filter(i=>i.kind==='setting').entries())simulate('list-setting-'+i,['s3:ListBucket'],[bucket],[{ContextKeyName:'s3:prefix',ContextKeyValues:[item.key],ContextKeyType:'string'}]);
  simulate('bucket-metadata',['s3:GetBucketVersioning','s3:GetEncryptionConfiguration'],[bucket]);
  simulate('file-publisher-assumption',['sts:AssumeRole'],[`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`]);
  // CDK asset reads/writes use the pre-existing file-publishing role, as in
  // earlier approved publications. Its actual S3 preflight remains separate.
  // Do not request SimulatePrincipalPolicy on that role: the deployment
  // principal's existing simulator grant is intentionally self-scoped.
  // Never use the CDK principal for dev artifact settings or as denial fallback.
  simulate('ecr',['ecr:DescribeRepositories','ecr:ListImages','ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'],[repo],[{ContextKeyName:'ecr:ImageTag',ContextKeyValues:[manifest.imageTag],ContextKeyType:'string'}]);
  simulate('ecr-auth',['ecr:GetAuthorizationToken'],['*']);
  for(const key of ['EXECUTION_GLOBAL','SCIENTIFIC_CAMPAIGN#'+campaign,'ADAPTIVE_CAMPAIGN#adaptive-acceptance-20260917']){
   simulate('reservation-'+key.split('#')[0],[key==='EXECUTION_GLOBAL'?'dynamodb:GetItem':'dynamodb:Query'],[`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`],[{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:[key],ContextKeyType:'stringList'}]);
  }
  const denied=simulations.flatMap(s=>s.rows.filter((r:any)=>r.decision!=='allowed'||r.missing.length).map((r:any)=>({check:s.name,...r})));
  save('complete',{at:new Date().toISOString(),baseline,calls,allAllowed:denied.length===0,denied,awsWrites:0,
   fullPublicationPreflightComplete:false,pending:['configured hosts and actual versions','reservations','S3 existence/encryption/versioning','Docker/ECR digest'],launchAuthorized:false});
  console.log(JSON.stringify({directory,calls,denied:denied.length,allAllowed:denied.length===0,awsWrites:0}));
  if(denied.length)process.exitCode=2;
 }
}catch(e:any){const failure={at:new Date().toISOString(),operation,request,calls,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};
 save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;}
