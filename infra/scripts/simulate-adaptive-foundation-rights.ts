/** Advisory, read-only IAM simulation from the just-inspected roles. No writes,
 * role fallback or calls to the prospective services. Stop on first API error. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const root=resolve(__dirname,'../..'),source=join(root,'artifacts/step14b/adaptive-foundation-rights-7e14041a-1732-4361-83c1-fda807e6d270');
const directory=join(root,'artifacts/step14b/adaptive-foundation-simulation-'+randomUUID());mkdirSync(directory);
let operation='local';const results:any[]=[];
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name+'.json'),scrub(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');assert(['sts:get-caller-identity','iam:simulate-principal-policy','iam:simulate-custom-policy'].includes(operation));
 const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
  {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(raw);}
try{
 assert.equal(process.argv.length,2);const complete=JSON.parse(readFileSync(join(source,'complete.json'),'utf8'));
 assert(Date.now()-Date.parse(complete.at)<3600000,'refresh rights inventory');
 const id=read(['sts','get-caller-identity']),account=id.Account;assert.match(account,/^\d{12}$/);
 assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const materialize=(file:string)=>JSON.parse(readFileSync(join(source,file),'utf8').replaceAll('<ACCOUNT_ID>',account));
 for(const label of ['deployment','cloudformation'])assert(!materialize(label+'-role.json').Role.PermissionsBoundary,'boundary requires independent inspection');
 const cfn=materialize('cloudformation-complete.json'),policy={Version:'2012-10-17',Statement:cfn.documents.flatMap((p:any)=>(p.PolicyDocument??p.version.PolicyVersion.Document).Statement)};
 const fn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway`,repo=`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`;
 const groups=[
  {name:'deployment-repository',role:'deployment',resource:repo,actions:['ecr:GetRepositoryPolicy','ecr:SetRepositoryPolicy','ecr:DescribeRepositories','ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage']},
  {name:'deployment-gateway-readback',role:'deployment',resource:fn,actions:['lambda:GetFunction','lambda:GetFunctionConfiguration','lambda:GetFunctionConcurrency','lambda:GetAlias','lambda:GetFunctionUrlConfig']},
  {name:'deployment-gateway-alias-readback',role:'deployment',resource:fn+':worker-ingress',actions:['lambda:GetAlias','lambda:GetFunctionUrlConfig']},
  {name:'cfn-gateway',role:'cloudformation',resource:fn,actions:['lambda:CreateFunction','lambda:GetFunction','lambda:GetFunctionConfiguration','lambda:DeleteFunction','lambda:TagResource','lambda:ListTags','lambda:PublishVersion','lambda:ListVersionsByFunction','lambda:GetFunctionConcurrency','lambda:PutFunctionConcurrency','lambda:DeleteFunctionConcurrency','lambda:CreateAlias','lambda:GetAlias','lambda:DeleteAlias','lambda:CreateFunctionUrlConfig','lambda:GetFunctionUrlConfig','lambda:DeleteFunctionUrlConfig']},
  {name:'cfn-gateway-qualified',role:'cloudformation',resource:fn+':worker-ingress',actions:['lambda:CreateAlias','lambda:GetAlias','lambda:DeleteAlias','lambda:CreateFunctionUrlConfig','lambda:GetFunctionUrlConfig','lambda:DeleteFunctionUrlConfig']},
  {name:'cfn-task-definition',role:'cloudformation',resource:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,actions:['ecs:RegisterTaskDefinition','ecs:DescribeTaskDefinition','ecs:TagResource','ecs:UntagResource','ecs:ListTagsForResource','ecs:DeregisterTaskDefinition']},
 ];
 for(const g of groups){
  const args=g.role==='deployment'?['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`]:['iam','simulate-custom-policy','--policy-input-list',JSON.stringify(policy)];
  const response=read([...args,'--action-names',...g.actions,'--resource-arns',g.resource,'--context-entries',JSON.stringify([
   {ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
   {ContextKeyName:'lambda:FunctionUrlAuthType',ContextKeyValues:['AWS_IAM'],ContextKeyType:'string'},
   {ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'}])]);
  assert(!response.IsTruncated);assert.equal(response.EvaluationResults.length,g.actions.length);
  const pairs=new Set(g.actions.map(a=>a.toLowerCase()));
  for(const e of response.EvaluationResults){assert(pairs.delete(e.EvalActionName.toLowerCase()));assert.equal(e.EvalResourceName,g.resource);}
  assert.equal(pairs.size,0);const result={group:g,response};results.push(result);save(g.name,result);
  console.log(JSON.stringify({group:g.name,allowed:response.EvaluationResults.filter((e:any)=>e.EvalDecision==='allowed').length,total:g.actions.length}));
 }
 const denied=results.flatMap(r=>r.response.EvaluationResults.filter((e:any)=>e.EvalDecision!=='allowed'||e.MissingContextValues?.length).map((e:any)=>({role:r.group.role,group:r.group.name,action:e.EvalActionName,resource:e.EvalResourceName,decision:e.EvalDecision,missingContext:e.MissingContextValues??[]})));
 save('complete',{at:new Date().toISOString(),source,awsWrites:0,advisoryOnly:true,cfnUsesCopiedCurrentPolicies:true,denied,allAllowed:denied.length===0});
 console.log(scrub({directory,denied,awsWrites:0}));if(denied.length)process.exitCode=2;
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};save('STOPPED',failure);console.error(scrub(failure));process.exitCode=1;}
