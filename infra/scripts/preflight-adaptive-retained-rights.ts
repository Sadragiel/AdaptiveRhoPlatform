/** Read-only permission gate for ADAPTIVE-HOST-RETAINED-DEPLOY. No live writes. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),source=process.argv[2],
 directory=join(artifacts,'adaptive-retained-rights-'+randomUUID());
let account='',operation='local',calls=0;
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),
 load=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account)),
 save=(n:string,v:unknown)=>writeFileSync(join(directory,n+'.json'),scrub(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');assert(['sts:get-caller-identity','iam:simulate-custom-policy','iam:simulate-principal-policy'].includes(operation));assert(++calls<=50);
 return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 assert.equal(process.argv.length,3);assert.match(source,/^adaptive-foundation-rights-[a-f0-9-]{36}$/);mkdirSync(directory);console.log(JSON.stringify({directory,readOnly:true}));
 const id=read(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const r=(f:string)=>load('artifacts/step14b/'+source+'/'+f+'.json');assert(Date.now()-Date.parse(r('complete').at)<1800000);
 const cfnDoc=r('cloudformation-managed-AdaptiveRhoAdaptiveFoundationCfnDeployment').PolicyVersion,
  inspect=r('deployment-managed-AdaptiveRhoPlatformAdaptiveBaselineReadOnly').PolicyVersion,
  expected=load('docs/aws/step14b-adaptive-host-release-inspection-policy.json');
 expected.Statement.push(load('docs/aws/step14b-adaptive-host-release-postdeploy-read.proposed.json'));
 assert(cfnDoc.IsDefaultVersion&&inspect.IsDefaultVersion);assert.deepEqual(cfnDoc.Document,load('docs/aws/step14b-adaptive-host-release-cfn-policy.proposed.json'));
 assert.deepEqual(inspect.Document,expected);assert.deepEqual(JSON.parse(r('repository-policy').policyText),load('docs/aws/step14b-adaptive-host-release-ecr-policy.proposed.json'));
 for(const label of ['deployment','cloudformation'])assert(!r(label+'-role').Role.PermissionsBoundary,'boundary requires independent review');
 const statements=r('cloudformation-complete').documents.flatMap((p:any)=>(p.PolicyDocument??p.version.PolicyVersion.Document).Statement);
 const groups:{name:string;role:string;resource:string;actions:string[];passedTo?:string}[]=[];
 const add=(name:string,role:string,resource:string,actions:string[],passedTo?:string)=>groups.push({name,role,resource,actions,passedTo});
 const fn=(n:string)=>`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${n}`;
 for(const n of ['gateway','controller','watchdog','completion']){
  add('cfn-'+n,'cfn',fn(n),['lambda:CreateFunction','lambda:GetFunction','lambda:GetFunctionConfiguration','lambda:DeleteFunction','lambda:UpdateFunctionCode','lambda:UpdateFunctionConfiguration',
   'lambda:TagResource','lambda:UntagResource','lambda:ListTags','lambda:PublishVersion','lambda:ListVersionsByFunction','lambda:GetFunctionConcurrency','lambda:PutFunctionConcurrency','lambda:DeleteFunctionConcurrency']);
  add('read-'+n,'deployment',fn(n),['lambda:GetFunction','lambda:GetFunctionConcurrency']);
  add('version-'+n,'cfn',fn(n)+':*',['lambda:GetFunction','lambda:DeleteFunction']);
  const role=`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-${n}`;
  add('role-'+n,'cfn',role,['iam:CreateRole','iam:GetRole','iam:DeleteRole','iam:TagRole','iam:UntagRole','iam:PutRolePolicy','iam:GetRolePolicy','iam:DeleteRolePolicy','iam:ListRolePolicies','iam:ListAttachedRolePolicies','iam:PassRole'],'lambda.amazonaws.com');
  add('read-role-'+n,'deployment',role,['iam:GetRole','iam:GetRolePolicy','iam:ListRolePolicies','iam:ListAttachedRolePolicies']);
  if(n!=='gateway')add('logs-'+n,'cfn',`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/adaptive-${n}`,['logs:CreateLogGroup','logs:PutRetentionPolicy','logs:DeleteLogGroup','logs:TagResource','logs:UntagResource','logs:ListTagsForResource']);
 }
 add('logs-list','cfn','*',['logs:DescribeLogGroups']);
 add('url','cfn',fn('gateway')+':worker-ingress',['lambda:CreateFunctionUrlConfig','lambda:GetFunctionUrlConfig','lambda:DeleteFunctionUrlConfig']);
 add('task','cfn',`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:*`,['ecs:RegisterTaskDefinition','ecs:TagResource','ecs:UntagResource','ecs:ListTagsForResource']);
 add('task-read','cfn','*',['ecs:DescribeTaskDefinition']);
 for(const n of ['adaptive-worker','adaptive-task-execution'])add('pass-'+n,'cfn',`arn:aws:iam::${account}:role/adaptive-rho-dev-${n}`,['iam:PassRole'],'ecs-tasks.amazonaws.com');
 for(const n of ['launch','finalizer-companion'])add('workflow-'+n,'cfn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${n}`,['states:DescribeStateMachine','states:UpdateStateMachine']);
 add('image','cfn',`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`,['ecr:GetRepositoryPolicy','ecr:BatchGetImage','ecr:GetDownloadUrlForLayer']);
 const results:any[]=[];
 for(const g of groups){
  // Remove only service-unrelated Allow statements to stay under Windows argv
  // size. Keep every Deny/NotAction/wildcard statement; never prune conditions.
  const services=new Set(g.actions.map(a=>a.split(':')[0].toLowerCase()));
  const relevant=statements.filter((s:any)=>s.Effect==='Deny'||s.NotAction||[s.Action].flat().some((a:string)=>a==='*'||services.has(a.split(':')[0].toLowerCase())));
  const policy=JSON.stringify({Version:'2012-10-17',Statement:relevant});assert(policy.length<24000);
  const args=g.role==='deployment'?['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`]:['iam','simulate-custom-policy','--policy-input-list',policy];
  const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
   {ContextKeyName:'lambda:FunctionUrlAuthType',ContextKeyValues:['AWS_IAM'],ContextKeyType:'string'},
   {ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'},
   ...(g.passedTo?[{ContextKeyName:'iam:PassedToService',ContextKeyValues:[g.passedTo],ContextKeyType:'string'}]:[])];
  const response=read([...args,'--action-names',...g.actions,'--resource-arns',g.resource,'--context-entries',JSON.stringify(context)]);save(g.name,{group:g,response});
  assert(!response.IsTruncated);assert.equal(response.EvaluationResults.length,g.actions.length);
  const missing=response.EvaluationResults.filter((e:any)=>e.EvalDecision!=='allowed'||e.MissingContextValues?.length);
  assert.equal(missing.length,0,'permission gate: '+scrub(missing.map((e:any)=>({action:e.EvalActionName,resource:e.EvalResourceName,decision:e.EvalDecision,missing:e.MissingContextValues}))));
  results.push({name:g.name,actions:g.actions.length,allAllowed:true});
 }
 save('complete',{at:new Date().toISOString(),source,calls,results,matchedUserRepairs:true,allAllowed:true,awsWrites:0,advisoryOnly:true,cfnUsesCopiedCurrentPolicies:true});
 console.log(JSON.stringify({directory,calls,groups:results.length,allAllowed:true,awsWrites:0}));
}catch(e:any){const failure={at:new Date().toISOString(),operation,calls,error:e.stderr?.toString()||e.message,awsWrites:0,stopped:true};save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;}
