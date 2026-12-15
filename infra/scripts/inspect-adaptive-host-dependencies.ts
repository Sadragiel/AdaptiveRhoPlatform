/** ADAPTIVE-HOST-DEPENDENCY-REVIEW. Reads ONE existing change set and live
 * dependencies. No publication, deploy, policy writes or workload operations.
 * This diagnostic does not relax the original 14-resource execution gate. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {inspectAdaptiveFoundationReadback} from '../lib/adaptive-foundation-template.js';
import {foundationImagePins} from '../lib/adaptive-foundation-release.js';
import {reviewAdaptiveHostReleaseChangeSet} from '../lib/adaptive-host-release.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),
 directory=join(artifacts,'adaptive-host-dependency-review-'+randomUUID()),
 release='adaptive-host-release-20260917',stack='AdaptiveRhoPlatform-dev-ExecutionPlane',
 control='AdaptiveRhoPlatform-dev-ControlPlane',name='step14b-adaptive-host-67671e27985f42089547108b960974f9';
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','cloudformation:describe-change-set',
 'cloudformation:get-template','cloudformation:describe-stacks','cloudformation:list-stack-resources',
 'ecs:list-tasks','ecs:describe-task-definition','stepfunctions:list-executions',
 'lambda:get-function','lambda:get-function-concurrency','lambda:get-alias','lambda:get-function-url-config',
 'iam:get-role','iam:list-role-policies','iam:list-attached-role-policies']);
let account='',operation='local',calls=0,request:unknown;
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),
 scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),
 load=(file:string)=>JSON.parse(readFileSync(join(artifacts,file),'utf8').replaceAll('<ACCOUNT_ID>',account));
function save(file:string,value:unknown){writeFileSync(join(directory,file+'.json'),scrub(value),{flag:'wx'});}
function read(args:string[],env?:NodeJS.ProcessEnv){
 operation=args.slice(0,2).join(':');request=args;assert(allowed.has(operation));assert(++calls<=45);
 return JSON.parse(execFileSync('aws',[...args,...(env?[]:['--profile','adaptive-rho-deploy']),
  '--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,
  timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...(env??process.env),AWS_MAX_ATTEMPTS:'1'}}));
}
try{
 assert.equal(process.argv.length,2);mkdirSync(directory);console.log(JSON.stringify({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);account=identity.Account;assert.match(account,/^\d{12}$/);
 assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',identity);
 const scope=load(release+'/scope.json');assert.equal(scope.name,name);
 const target=load(release+'/template.redacted.json');assert.equal(hash(target),scope.templateHash);
 const credentials=read(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,
  '--role-session-name','adaptive-host-dependency-review','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:credentials.AccessKeyId,AWS_SECRET_ACCESS_KEY:credentials.SecretAccessKey,AWS_SESSION_TOKEN:credentials.SessionToken};
 const changeSet=read(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],env);
 save('change-set-properties',changeSet);
 assert.equal(changeSet.StackName,stack);assert.equal(changeSet.ChangeSetName,name);
 assert.equal(changeSet.Status,'CREATE_COMPLETE');assert.equal(changeSet.ExecutionStatus,'AVAILABLE');assert(!changeSet.NextToken);
 const getTemplate=(s:string,change?:string)=>{
  const response=read(['cloudformation','get-template','--stack-name',s,'--template-stage','Original',
   ...(change?['--change-set-name',change]:[])],env);
  return typeof response.TemplateBody==='string'?JSON.parse(response.TemplateBody):response.TemplateBody;
 };
 const proposed=getTemplate(stack,name);save('proposed-template',proposed);
 assert.equal(hash(proposed),scope.templateHash);assert.deepEqual(proposed,target);
 const gate=load(scope.gateFolder+'/complete.json'),inventories:Record<string,any[]>={};
 let baseline:any;
 for(const [s,label,count]of [[stack,'ExecutionPlane',117],[control,'ControlPlane',97]]as const){
  const summary=read(['cloudformation','describe-stacks','--stack-name',s],env).Stacks[0];save(label+'-summary',summary);
  assert.equal(summary.StackStatus,'UPDATE_COMPLETE');
  const t=getTemplate(s);save(label+'-template',t);assert.deepEqual(t,load(gate.baseline+'/'+label+'-template.json'));
  const resources=read(['cloudformation','list-stack-resources','--stack-name',s],env);save(label+'-resources',resources);
  assert(!resources.NextToken);assert.equal(resources.StackResourceSummaries.length,count);inventories[s]=resources.StackResourceSummaries;
  for(const old of load(gate.baseline+'/'+label+'-resources.json'))assert.equal(
   inventories[s].find(r=>r.LogicalResourceId===old.LogicalResourceId)?.PhysicalResourceId,old.PhysicalResourceId);
  if(s===stack){baseline=t;assert.equal(hash(t),scope.baselineHash);}
 }
 for(const status of ['RUNNING','PENDING']){
  const r=read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);save('ecs-'+status,r);
  assert(!r.nextToken);assert.equal(r.taskArns.length,0,'active ECS tasks');
 }
 const flows=Object.values(inventories).flat().filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachine');assert.equal(flows.length,7);
 for(let i=0;i<flows.length;i++){
  const r=read(['stepfunctions','list-executions','--state-machine-arn',flows[i].PhysicalResourceId,'--status-filter','RUNNING']);
  save('workflow-'+i,{arn:flows[i].PhysicalResourceId,...r});assert(!r.nextToken);assert.equal(r.executions.length,0,'active workflow');
 }
 const fn='adaptive-rho-dev-adaptive-gateway',alias=read(['lambda','get-alias','--function-name',fn,'--name','worker-ingress']);
 const getFunction=(qualifier?:string)=>read(['lambda','get-function','--function-name',fn,
  ...(qualifier?['--qualifier',qualifier]:[]),'--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']);
 const snapshot={gateway:getFunction(),version:getFunction(alias.FunctionVersion),alias,
  concurrency:read(['lambda','get-function-concurrency','--function-name',fn]),
  url:read(['lambda','get-function-url-config','--function-name',fn,'--qualifier','worker-ingress']),
  workerRole:read(['iam','get-role','--role-name','adaptive-rho-dev-adaptive-worker']).Role,
  workerInlinePolicies:read(['iam','list-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).PolicyNames,
  workerAttachedPolicies:read(['iam','list-attached-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).AttachedPolicies,
  task:read(['ecs','describe-task-definition','--task-definition',
   inventories[stack].find(r=>r.LogicalResourceId==='AdaptiveWorkerTask').PhysicalResourceId]).taskDefinition};
 save('foundation-snapshot',snapshot);
 const readback=inspectAdaptiveFoundationReadback(account,{host:foundationImagePins.host.platform,worker:foundationImagePins.worker.platform},snapshot);
 assert.deepEqual(readback,load('adaptive-foundation-release-20260917/verified.json').readback);
 const existingUnchanged=Object.keys(baseline.Resources).filter(id=>id!=='AdaptiveGatewayFunction');
 assert.equal(existingUnchanged.length,116);
 for(const id of existingUnchanged)assert.deepEqual(proposed.Resources[id],baseline.Resources[id]);
 for(const [key,value]of Object.entries(baseline))if(key!=='Resources')assert.deepEqual(proposed[key],value);
 assert.deepEqual(proposed.Resources.AdaptiveGatewayFunction.Properties.FunctionName,baseline.Resources.AdaptiveGatewayFunction.Properties.FunctionName);
 for(const k of ['DeletionPolicy','UpdateReplacePolicy'])assert.equal(proposed.Resources.AdaptiveWorkerTask[k],'Retain');
 const profile=load(release+'/profile.redacted.json'),inventory=load(release+'/inventory.redacted.json');
 assert.equal(profile.gateway.urlDomain,readback.urlDomain);assert.equal(profile.gateway.roleId,readback.workerRoleId);
 assert.equal(profile.runtime.taskDefinition,readback.taskDefinition);assert.equal(inventory.runtime.taskDefinition,readback.taskDefinition);
 assert.equal(inventory.taskTemplateHash,hash(baseline.Resources.AdaptiveWorkerTask));
 assert.equal(profile.runtimeInventoryHash,hash(inventory));
 let strictRejected=false;try{reviewAdaptiveHostReleaseChangeSet(changeSet,proposed);}catch{strictRejected=true;}
 assert(strictRejected,'changed scope must not be silently authorized by diagnosis');
 const changes=changeSet.Changes.map((c:any)=>c.ResourceChange);
 save('complete',{at:new Date().toISOString(),calls,readOnly:true,awsWrites:0,name,baselineHash:hash(baseline),templateHash:hash(proposed),
  strictOriginalGateRejected:strictRejected,existingUnchanged:existingUnchanged.length,readback,
  stacksStable:true,ecsIdle:true,workflowsIdle:7,profileAndInventoryPinsMatched:true,
  changes:changes.map((c:any)=>({id:c.LogicalResourceId,type:c.ResourceType,action:c.Action,replacement:c.Replacement,
   beforeContext:c.BeforeContext,afterContext:c.AfterContext,details:c.Details})),executeAuthorized:false,launchAuthorized:false});
 console.log(JSON.stringify({directory,calls,readOnlyInspectionComplete:true,strictOriginalGateRejected:strictRejected,awsWrites:0}));
}catch(e:any){
 const error=(e?.stderr?.toString()||e.message).replace(/https?:\/\/\S+/g,'<URL_REDACTED>');
 const failure={at:new Date().toISOString(),operation,request,calls,error,stopped:true,awsWrites:0};
 save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;
}
