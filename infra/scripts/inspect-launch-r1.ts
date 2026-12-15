/** Group R1 read-only inventory. Sequential calls; ANY error stops, no fallback
 * identity, resource mutation, drift-detection launch or runtime invocation. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..');let operation='local',directory='',account='';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'<NOTIFICATION_EMAIL>');
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
const read=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const save=(name:string,value:unknown)=>writeFileSync(join(directory,name),scrub(value),{flag:'wx'});
function main(){
 account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
 directory=join(root,'artifacts/step14b','launch-r1-inventory-'+randomUUID());mkdirSync(directory);console.log(JSON.stringify({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const creds=read(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','step14b-launch-r1-inspect','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:creds.AccessKeyId,AWS_SECRET_ACCESS_KEY:creds.SecretAccessKey,AWS_SESSION_TOKEN:creds.SessionToken};
 const stacks:any[]=[];const inventories:any[]=[];
 for(const plane of ['ExecutionPlane','ControlPlane']){
  const name=`AdaptiveRhoPlatform-dev-${plane}`,state=cli(['cloudformation','describe-stacks','--stack-name',name],env).Stacks[0];
  const got=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original'],env),template=typeof got.TemplateBody==='string'?JSON.parse(got.TemplateBody):got.TemplateBody;
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',name],env).StackResourceSummaries;
  const summary={name,status:state.StackStatus,templateHash:contentHash(Buffer.from(JSON.stringify(template))),resourceCount:Object.keys(template.Resources).length,parameters:state.Parameters,outputs:state.Outputs,role:state.RoleARN};
  save(plane+'-template.redacted.json',template);save(plane+'-resources.redacted.json',resources);save(plane+'-summary.redacted.json',summary);
  stacks.push(summary);inventories.push(...resources);console.log(JSON.stringify({stack:name,status:summary.status,templateHash:summary.templateHash,resources:summary.resourceCount}));
 }
 for(const status of ['RUNNING','PENDING']){const r=read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);save('tasks-'+status+'.json',r);console.log(JSON.stringify({ecsStatus:status,count:r.taskArns.length}));}
 for(const kind of ['observer','dispatcher','validator','finalizer','controller']){
  const qualifier=['finalizer','dispatcher'].includes(kind)?'2':'1',name='adaptive-rho-dev-scientific-'+kind;
  const r=read(['lambda','get-function','--function-name',name,'--qualifier',qualifier,'--query','{Configuration:Configuration,Concurrency:Concurrency}']);save(kind+'-function.redacted.json',r);
  console.log(JSON.stringify({function:name,version:r.Configuration.Version,state:r.Configuration.State,code:r.Configuration.CodeSha256}));
 }
 for(const item of inventories.filter(x=>x.ResourceType==='AWS::ECS::TaskDefinition'&&x.LogicalResourceId.startsWith('ScientificV2'))){const r=read(['ecs','describe-task-definition','--task-definition',item.PhysicalResourceId]);save(item.LogicalResourceId+'-definition.redacted.json',r);console.log(JSON.stringify({taskDefinition:item.LogicalResourceId,revision:r.taskDefinition.revision}));}
 for(const item of inventories.filter(x=>x.ResourceType==='AWS::StepFunctions::StateMachine')){
  const r=read(['stepfunctions','describe-state-machine','--state-machine-arn',item.PhysicalResourceId]);save(item.LogicalResourceId+'-workflow.redacted.json',r);
  const running=read(['stepfunctions','list-executions','--state-machine-arn',item.PhysicalResourceId,'--status-filter','RUNNING']);save(item.LogicalResourceId+'-running.redacted.json',running);console.log(JSON.stringify({workflow:item.LogicalResourceId,status:r.status,running:running.executions.length}));
 }
 // Exact dev and account budget names; read-only, never alter the old My Budget.
 for(const name of ['adaptive-rho-dev-monthly-5usd','AdaptiveRhoPlatform-Monthly-20USD']){const r=read(['budgets','describe-budget','--account-id',account,'--budget-name',name]);save(name+'-budget.redacted.json',r);console.log(JSON.stringify({budget:name,limit:r.Budget.BudgetLimit,spend:r.Budget.CalculatedSpend}));}
 for(const name of [`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,'adaptive-rho-dev-scientific-dispatcher','adaptive-rho-dev-scientific-v2-workflow']){
  const r=read(['iam','get-role','--role-name',name]);save(name.replaceAll(account,'ACCOUNT')+'-role.json',r);
  const inline=read(['iam','list-role-policies','--role-name',name]),attached=read(['iam','list-attached-role-policies','--role-name',name]);const policies=[];
  for(const policy of inline.PolicyNames)policies.push(read(['iam','get-role-policy','--role-name',name,'--policy-name',policy]));
  for(const policy of attached.AttachedPolicies){const meta=read(['iam','get-policy','--policy-arn',policy.PolicyArn]);policies.push({metadata:meta,version:read(['iam','get-policy-version','--policy-arn',policy.PolicyArn,'--version-id',meta.Policy.DefaultVersionId])});}
  save(name.replaceAll(account,'ACCOUNT')+'-policies.json',{inline,attached,policies});console.log(JSON.stringify({role:name.replaceAll(account,'<ACCOUNT_ID>'),inline:inline.PolicyNames.length,attached:attached.AttachedPolicies.length}));
 }
 save('complete.json',{completedAt:new Date().toISOString(),readOnly:true,stacks:stacks.map(({name,status,templateHash,resourceCount})=>({name,status,templateHash,resourceCount})),networkAndConfigurationBindingsStillRequireReview:true});console.log(JSON.stringify({readOnlyInventoryComplete:true}));
}
try{main();}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e?.message,stopped:true,readOnly:true};if(directory)save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
