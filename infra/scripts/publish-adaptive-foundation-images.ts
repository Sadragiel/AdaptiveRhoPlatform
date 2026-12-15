/** Explicit ADAPTIVE-FOUNDATION authority: publish two frozen image tags only.
 * No ECR policy write (user already applied exact append), deployment or launch.
 * Durable one-shot intents, immutable tags, captured credentials never logged. */
import assert from 'node:assert/strict';import {execFileSync,execFile} from 'node:child_process';import {promisify} from 'node:util';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {join,resolve} from 'node:path';import {homedir} from 'node:os';import {randomUUID} from 'node:crypto';
import {foundationImagePins,foundationReleaseDirectory,inspectFoundationManifest} from '../lib/adaptive-foundation-release.js';
import {adaptiveGatewayImagePolicy} from '../lib/adaptive-foundation-template.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b',foundationReleaseDirectory);
const baseline=join(root,'artifacts/step14b/adaptive-baseline-ef890666-29fe-4c5e-ad0e-9c32170411ad');
const rights=join(root,'artifacts/step14b/adaptive-foundation-rights-8598a872-f4f3-4b77-ad0d-9b5e423f4a0f');
mkdirSync(dir,{recursive:true});let operation='local',account='';
const scrub=(v:any)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
function save(name:string,v:any){const fd=openSync(join(dir,name+'.json'),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account).replaceAll('ACCOUNT_ID',account));
function run(bin:string,args:string[],input?:string){operation=bin+':'+args.slice(0,2).join(':');return execFileSync(bin,args,{encoding:'utf8',input,windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['pipe','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});}
function aws(args:string[]){assert(['sts:get-caller-identity','ecr:describe-repositories','ecr:get-repository-policy','ecr:list-images','ecr:describe-images','ecr:batch-get-image','iam:simulate-principal-policy'].includes(args.slice(0,2).join(':')));return JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));}
async function main(){
 assert.equal(process.argv.length,2);const id=aws(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 for(const [folder,key]of [[baseline,'completedAt'],[rights,'at']])assert(Date.now()-Date.parse(load(join(folder,'complete.json'))[key])<1800000,'refresh baseline/rights before publication');
 const cfn=load(join(rights,'cloudformation-managed-AdaptiveRhoAdaptiveFoundationCfnDeployment.json')).PolicyVersion;
 assert(cfn.IsDefaultVersion);assert.deepEqual(cfn.Document,load(join(root,'docs/aws/step14b-adaptive-foundation-cfn-additions.json')));
 assert(load(join(rights,'cloudformation-attachments.json')).AttachedPolicies.some((p:any)=>p.PolicyArn===`arn:aws:iam::${account}:policy/AdaptiveRhoAdaptiveFoundationCfnDeployment`));
 const inspection=load(join(rights,'deployment-managed-AdaptiveRhoPlatformAdaptiveBaselineReadOnly.json')).PolicyVersion;assert(inspection.IsDefaultVersion);
 for(const s of load(join(root,'docs/aws/step14b-adaptive-foundation-inspection-additions.json')))assert(inspection.Document.Statement.some((p:any)=>JSON.stringify(p)===JSON.stringify(s)));
 const oldRepo=JSON.parse(load(join(root,'artifacts/step14b/adaptive-foundation-rights-7e14041a-1732-4361-83c1-fda807e6d270/repository-policy.json')).policyText);
 const repo=aws(['ecr','describe-repositories','--repository-names','adaptive-rho-dev-workers']).repositories;
 assert.equal(repo.length,1);assert.equal(repo[0].imageTagMutability,'IMMUTABLE');assert.equal(repo[0].imageTagMutabilityExclusionFilters?.length??0,0);
 const actualPolicy=JSON.parse(aws(['ecr','get-repository-policy','--repository-name','adaptive-rho-dev-workers']).policyText);
 assert.deepEqual(actualPolicy,adaptiveGatewayImagePolicy(oldRepo,contentHash(Buffer.from(JSON.stringify(oldRepo))),account));
 const actions=['ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'];
 const sim=aws(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names',...actions,'--resource-arns',repo[0].repositoryArn,'--context-entries',JSON.stringify([{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'}])]);
 assert(!sim.IsTruncated);assert.equal(sim.EvaluationResults.length,actions.length);assert(sim.EvaluationResults.every((x:any)=>x.EvalDecision==='allowed'));save('publication-preflight-'+randomUUID(),{at:new Date().toISOString(),baseline,rights,simulation:sim,ecrPolicy:actualPolicy,awsWrites:0});
 for(const [kind,p]of Object.entries(foundationImagePins)){
  for(const [file,sha]of Object.entries(p.files))assert.equal(contentHash(readFileSync(join(root,'artifacts/step14b',p.folder,file))),sha);
  const local=JSON.parse(run('docker',['image','inspect',p.local]))[0];assert.equal(local.Id,p.index);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Config.User,'65532:65532');
 }
 for(const [kind,p]of Object.entries(foundationImagePins)){
  const existing=aws(['ecr','list-images','--repository-name','adaptive-rho-dev-workers']).imageIds.filter((i:any)=>i.imageTag===p.tag);assert(existing.length<=1);
  if(!existing.length){
   assert(!existsSync(join(dir,kind+'-push-intent.json')),'uncertain push: reconcile read-only; never replay');
   const config=JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8'));assert.equal(config.credsStore,'desktop','protected Docker credentials store required');
   const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,target=registry+'/adaptive-rho-dev-workers:'+p.tag;
   let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
   try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
   run('docker',['tag',p.index,target]);save(kind+'-push-intent',{at:new Date().toISOString(),...p});
   console.log(JSON.stringify({kind,pushing:true,tag:p.tag}));operation='docker:push:'+kind;
   await promisify(execFile)('docker',['push',target],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:16e6});
   save(kind+'-push-ack',{at:new Date().toISOString(),tag:p.tag,exitCode:0});
  }else assert.equal(existing[0].imageDigest,p.index,'never overwrite a differing tag');
  const detail=aws(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageTag='+p.tag]).imageDetails;assert.equal(detail.length,1);assert.equal(detail[0].imageDigest,p.index);
  const bytes=(digest:string)=>{const response=aws(['ecr','batch-get-image','--repository-name','adaptive-rho-dev-workers','--image-ids','imageDigest='+digest]);assert.equal(response.failures.length,0);assert.equal(response.images.length,1);assert.equal(response.images[0].imageId.imageDigest,digest);return response.images[0].imageManifest;};
  const proof=inspectFoundationManifest(kind as keyof typeof foundationImagePins,bytes(p.index),bytes(p.platform));
  const receipt={at:new Date().toISOString(),tag:p.tag,...proof,deployed:false};
  if(!existsSync(join(dir,kind+'-image-verified.json')))save(kind+'-image-verified',receipt);else save(kind+'-image-reverified-'+randomUUID(),receipt);
  console.log(JSON.stringify({kind,...proof,verified:true}));
 }
 save('publication-complete-'+randomUUID(),{at:new Date().toISOString(),images:2,overwrites:0,policyWrites:0,deployed:false,invoked:false});
}
main().catch((e:any)=>{const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-publication-'+randomUUID(),failure);console.error(scrub(failure));process.exitCode=1;});
