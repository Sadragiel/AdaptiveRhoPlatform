/** Exact Group B2 authority. Never publishes, funds, invokes, deletes, retries
 * execution, or edits IAM directly. All reads/writes sequential; any error stops. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchLaunchParentDefinitionV2} from '../lib/scientific-launch-template-v2.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/launch-b1-edfd6de3-61a9-4ce8-9cce-96f822fb6e9e');
const inventory=join(root,'artifacts/step14b/launch-group-a-inventory-6dd02e9b-5770-483f-abea-471fb078dc00');
const [mode,plane,account]=process.argv.slice(2);assert.equal(process.argv.length,5);
assert(['execute','status','verify'].includes(mode));assert(['ExecutionPlane','ControlPlane'].includes(plane));assert.match(account,/^[0-9]{12}$/);
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(dir,name),scrub(v),{flag:'wx'});
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const scope=read(join(dir,'scope.json')),r=scope.reviews[plane],stack=`AdaptiveRhoPlatform-dev-${plane}`;
assert.equal(scope.reviews.ExecutionPlane.name,'step14b-launch-execution-a3f8947911a14ebc8bf0af630de2555b');
assert.equal(scope.reviews.ControlPlane.name,'step14b-launch-control-ad68314f95d2484582a71f195fa19808');
const target=read(join(dir,plane+'.redacted.json'));assert.equal(hash(target),r.templateHash);
let operation='local';
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
const operator=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function main(){
 const id=operator(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=operator(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','step14b-launch-b2','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const template=(s:string,change?:string)=>{const t=cli(['cloudformation','get-template','--stack-name',s,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;};
 const state=()=>cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
 const events=()=>{const intent=read(join(dir,plane+'-execute-intent.json'));const all=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;
  const failed=all.filter((e:any)=>(e.ClientRequestToken===r.name||Date.parse(e.Timestamp)>=Date.parse(intent.time))&&(/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??'')));
  if(failed.length){save(plane+'-failed-events-'+randomUUID()+'.json',failed);throw Error('CloudFormation failure: '+JSON.stringify(failed.map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}))));}};
 const idle=()=>{
  for(const status of ['RUNNING','PENDING'])assert.equal(operator(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns.length,0);
  for(const p of ['ExecutionPlane','ControlPlane'])for(const item of read(join(inventory,p+'-resources.redacted.json')).filter((x:any)=>x.ResourceType==='AWS::StepFunctions::StateMachine'))
   assert.equal(operator(['stepfunctions','list-executions','--state-machine-arn',item.PhysicalResourceId,'--status-filter','RUNNING']).executions.length,0);
 };
 if(mode==='execute'){
  assert(existsSync(join(inventory,'complete.json')));assert(scope.deadline>Math.floor(Date.now()/1000));
  assert(!existsSync(join(dir,plane+'-execute-intent.json')),'intent already exists: status/verify only, never replay');
  if(plane==='ControlPlane')assert(existsSync(join(dir,'ExecutionPlane-b2-verified.json')),'verify ExecutionPlane before ControlPlane');
  for(const p of ['ExecutionPlane','ControlPlane']){
   const expected=p==='ExecutionPlane'&&plane==='ControlPlane'?scope.reviews[p].templateHash:scope.reviews[p].baselineHash;
   assert.equal(hash(template(`AdaptiveRhoPlatform-dev-${p}`)),expected);
  }
  const s=state();assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',r.name],env);assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);
  const changes=cs.Changes.map((x:any)=>x.ResourceChange);assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),[...r.added,...r.modified].sort());
  for(const x of changes){assert.equal(x.ResourceType,target.Resources[x.LogicalResourceId].Type);assert.equal(x.Action,r.added.includes(x.LogicalResourceId)?'Add':'Modify');if(x.Action==='Modify')assert.equal(x.Replacement,'False');}
  assert.equal(hash(template(stack,r.name)),r.templateHash);idle();
  if(plane==='ControlPlane'){
   const d=operator(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-dispatcher','--qualifier','2','--query','Configuration']);
   assert.equal(d.Version,'2');assert.equal(d.State,'Active');const e=read(join(dir,'ExecutionPlane.redacted.json'));
   assert.equal(d.CodeSha256,e.Resources.ScientificV2LaunchingDispatcherVersion.Properties.CodeSha256);
   assert.deepEqual(d.Environment.Variables,e.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables);
  }
  save(plane+'-execute-intent.json',{name:r.name,time:new Date().toISOString(),templateHash:r.templateHash});
  cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',r.name,'--client-request-token',r.name],env);
  save(plane+'-execute-ack.json',{name:r.name,acknowledged:true,time:new Date().toISOString()});console.log(scrub({name:r.name,accepted:true,runtimeInvoked:false}));return;
 }
 assert(existsSync(join(dir,plane+'-execute-intent.json')));const s=state();events();
 console.log(scrub({stack,status:s.StackStatus}));
 if(mode==='status')return;
 assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template(stack)),r.templateHash);
 const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries;
 assert.equal(resources.length,Object.keys(target.Resources).length);
 const old=read(join(inventory,plane+'-resources.redacted.json'));
 for(const item of old){const actual=resources.find((v:any)=>v.LogicalResourceId===item.LogicalResourceId);assert(actual);assert.equal(actual.PhysicalResourceId,item.PhysicalResourceId);}
 save(plane+'-deployed-resources-'+randomUUID()+'.json',resources);
 if(plane==='ExecutionPlane'){
  for(const [logical,expected]of [['ScientificV2ControllerVersion',`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:1`],['ScientificV2LaunchingDispatcherVersion',`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:2`],['ScientificV2LaunchWorkflowVersion',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`]])assert.equal(resources.find((v:any)=>v.LogicalResourceId===logical)?.PhysicalResourceId,expected);
  for(const [kind,version,logical,ver]of [['controller','1','ScientificV2ControllerFunction','ScientificV2ControllerVersion'],['dispatcher','2','ScientificV2DispatcherFunction','ScientificV2LaunchingDispatcherVersion']]){
   const got=operator(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-'+kind,'--qualifier',version,'--query','{Configuration:Configuration,Concurrency:Concurrency}']),f=got.Configuration,p=target.Resources[logical].Properties;
   assert.equal(f.Version,version);assert.equal(f.State,'Active');assert.equal(f.CodeSha256,target.Resources[ver].Properties.CodeSha256);assert.equal(f.MemorySize,p.MemorySize);assert.equal(f.Timeout,p.Timeout);assert.deepEqual(f.Environment.Variables,p.Environment.Variables);
   assert.equal(f.Role,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${kind}`);save(kind+'-b2-readback-'+randomUUID()+'.json',got);
  }
  const flow=operator(['stepfunctions','describe-state-machine','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`]);
  assert.equal(flow.status,'ACTIVE');assert.equal(flow.type,'STANDARD');assert.deepEqual(JSON.parse(flow.definition),target.Resources.ScientificV2LaunchWorkflow.Properties.Definition);save('launch-b2-readback-'+randomUUID()+'.json',flow);
  const attached=operator(['iam','list-attached-role-policies','--role-name','adaptive-rho-dev-scientific-controller']);
  assert.deepEqual(attached.AttachedPolicies.map((p:any)=>p.PolicyArn).sort(),['a','b'].map(x=>`arn:aws:iam::${account}:policy/adaptive-rho-dev-scientific-controller-${x}`));
  for(const part of ['A','B']){const arn=`arn:aws:iam::${account}:policy/adaptive-rho-dev-scientific-controller-${part.toLowerCase()}`,meta=operator(['iam','get-policy','--policy-arn',arn]);const policy=operator(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.Policy.DefaultVersionId]);assert.deepEqual(policy.PolicyVersion.Document,target.Resources['ScientificV2ControllerPolicy'+part].Properties.PolicyDocument);save('controller-policy-'+part+'-b2-'+randomUUID()+'.json',policy);}
 }else{
  const before=read(join(inventory,'ScientificV2Workflow80641A01-workflow.redacted.json'));
  const priorDefinition=JSON.parse(before.definition),dispatcher=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:2`;
  const expected=patchLaunchParentDefinitionV2(priorDefinition,hash(priorDefinition),dispatcher);
  const actual=operator(['stepfunctions','describe-state-machine','--state-machine-arn',before.stateMachineArn]);
  assert.equal(actual.status,'ACTIVE');assert.equal(actual.type,before.type);assert.equal(actual.roleArn,before.roleArn);
  assert.deepEqual(JSON.parse(actual.definition),expected.definition);save('parent-workflow-b2-'+randomUUID()+'.json',actual);
  const policies=read(join(inventory,'adaptive-rho-dev-scientific-v2-workflow-policies.json'));
  assert.equal(policies.inline.PolicyNames.length,1);
  const prior=policies.policies.find((p:any)=>p.PolicyName===policies.inline.PolicyNames[0]);assert(prior?.PolicyDocument);
  const document=structuredClone(prior.PolicyDocument);document.Statement.push(...expected.parentRoleAddition.Statement);
  const policy=operator(['iam','get-role-policy','--role-name','adaptive-rho-dev-scientific-v2-workflow','--policy-name',prior.PolicyName]);
  assert.deepEqual(policy.PolicyDocument,document);save('parent-policy-b2-'+randomUUID()+'.json',policy);
 }
 idle();save(plane+'-b2-verified.json',{name:r.name,verifiedAt:new Date().toISOString(),templateHash:r.templateHash,status:s.StackStatus,preservedPhysicalIds:old.length,runtimeInvoked:false});console.log(scrub({verified:true,plane,templateHash:r.templateHash}));
}
try{main();}catch(e:any){const fail={operation,error:e?.stderr?.toString()||e.message,stopped:true};save('B2-STOPPED-'+randomUUID()+'.json',fail);console.error(scrub(fail));process.exitCode=1;}
