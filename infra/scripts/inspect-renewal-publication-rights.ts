/** Read-only, grouped deployment-principal publication simulation.
 * No actual S3/ECR writes. Simulator decisions are advisory, not proof of a
 * successful upload. First API error stops the audit; no principal fallback. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const [account,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);
const dir=resolve(__dirname,'../../artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
const run=randomUUID(),results:any[]=[];let operation='local',check='';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(name:string,value:unknown){const fd=openSync(join(dir,name),'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function read(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
function inspect(name:string,actions:string[],resources:string[],context:any[]=[]){
 check=name;const request={actions,resources,context:[
  {ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
  {ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'},...context]};
 const response=read(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names',...actions,'--resource-arns',...resources,'--context-entries',JSON.stringify(request.context)]);
 results.push({name,request,response});save(`publication-rights-${run}-${results.length}.json`,results.at(-1));
 assert(!response.IsTruncated);
 const evaluations=response.EvaluationResults.flatMap((e:any)=>e.ResourceSpecificResults?.length
  ?e.ResourceSpecificResults.map((r:any)=>({EvalActionName:e.EvalActionName,EvalResourceName:r.EvalResourceName,EvalDecision:r.EvalResourceDecision,MissingContextValues:[...new Set([...(e.MissingContextValues??[]),...(r.MissingContextValues??[])])]}))
  :[e]);
 assert.equal(evaluations.length,actions.length*resources.length);
 const expected=new Set(actions.flatMap(a=>resources.map(r=>`${a}\n${r}`)));
 for(const e of evaluations){assert(expected.delete(`${e.EvalActionName}\n${e.EvalResourceName}`),'unknown/duplicate simulation pair');assert(['allowed','implicitDeny','explicitDeny'].includes(e.EvalDecision));}
 assert.equal(expected.size,0);results.at(-1).evaluations=evaluations;
 console.log(JSON.stringify({check:name,allowed:evaluations.filter((e:any)=>e.EvalDecision==='allowed'&&!(e.MissingContextValues??[]).length).length,total:evaluations.length}));
}
try{
 for(const item of manifest.settings){const bytes=readFileSync(join(dir,item.file));assert.equal(bytes.length,item.bytes);assert.equal(contentHash(bytes),item.sha256);}
 const id=read(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1`;
 inspect('seven-settings-read-publish',['s3:GetObject','s3:GetObjectVersion','s3:PutObject'],manifest.settings.map((s:any)=>`${bucket}/${s.key}`),[{ContextKeyName:'s3:if-none-match',ContextKeyValues:['*'],ContextKeyType:'string'}]);
 for(const [n,item]of manifest.settings.entries())inspect('settings-list-prefix-'+n,['s3:ListBucket'],[bucket],[{ContextKeyName:'s3:prefix',ContextKeyValues:[item.key],ContextKeyType:'string'}]);
 inspect('artifact-versioning',['s3:GetBucketVersioning'],[bucket]);
 inspect('validator-repository-publication',['ecr:DescribeRepositories','ecr:ListImages','ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'],[`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`],[{ContextKeyName:'ecr:ImageTag',ContextKeyValues:[manifest.imageTag],ContextKeyType:'string'}]);
 inspect('ecr-authentication',['ecr:GetAuthorizationToken'],['*']);
 inspect('cdk-publishing-and-deploy-assume',['sts:AssumeRole'],['file-publishing-role','deploy-role'].map(kind=>`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`));
 const denied=results.flatMap(r=>r.evaluations.filter((e:any)=>e.EvalDecision!=='allowed'||(e.MissingContextValues??[]).length).map((e:any)=>({check:r.name,action:e.EvalActionName,resource:e.EvalResourceName,decision:e.EvalDecision,missingContext:e.MissingContextValues??[]})));
 save('publication-rights-complete-'+run+'.json',{at:new Date().toISOString(),results,denied,allAllowed:denied.length===0,advisoryOnly:true,awsWrites:0});
 console.log(scrub({complete:true,denied:denied.length,awsWrites:0,next:denied.length?'BLOCKED: obtain scoped permission decision before publication':'Perform actual read-only publication preflight'}));
 if(denied.length)process.exitCode=2;
}catch(e:any){const failure={at:new Date().toISOString(),operation,check,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};save('STOPPED-publication-rights-'+run+'.json',failure);console.error(scrub(failure));process.exitCode=1;}
