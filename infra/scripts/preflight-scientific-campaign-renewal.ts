/** Read-only renewal inventory. No publishing, deployment, funding or workload APIs.
 * Fail closed on first AWS error; never switch principals to bypass a denial. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertScientificVersionStartPoliciesV2} from '../lib/scientific-start-policy-v2.js';
const [account,recovery,...extra]=process.argv.slice(2);
assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);
assert(recovery===undefined||recovery==='rollback-recovery');
const root=resolve(__dirname,'../..');
const dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
assert(existsSync(join(dir,'APPROVAL.md')));
if(recovery){assert(existsSync(join(dir,'ROLLBACK_RECOVERY_APPROVAL.md')));assert.equal(JSON.parse(readFileSync(join(dir,'rollback-recovery/rollback-status-complete.json'),'utf8')).status,'UPDATE_ROLLBACK_COMPLETE');}
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const load=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account));
const run=randomUUID(),evidence:any={at:new Date().toISOString(),run,awsWrites:0,campaign:manifest.campaign,checks:[]};
let operation='local',resource='';
function save(name:string,value:unknown){const fd=openSync(join(dir,name),'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){
 operation=args.slice(0,2).join(':');
 const result=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{
  encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
 return result.trim()?JSON.parse(result):{};
}
const operator=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function checkpoint(label:string,value:unknown){evidence.checks.push({label,value});save(`preflight-${run}-${evidence.checks.length}.json`,{...evidence,complete:false});console.log(label+' PASS');}
function main(){
 resource='deployment identity';const id=operator(['sts','get-caller-identity']);
 assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);checkpoint('identity',id);
 resource=`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`;
 const c=operator(['sts','assume-role','--role-arn',resource,'--role-session-name','campaign-renewal-preflight','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const baselines={
  ExecutionPlane:{path:'artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157/ExecutionPlane.redacted.json',hash:'sha256:cc398dcfb74f15b8721d9cbfa1e0f794a7028e092c346e16e7b466cbfc1d870e'},
  ControlPlane:{path:'artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/ControlPlane.redacted.json',hash:'sha256:6022bf9663dd503720784bd1433a0d21f917d13fd3fc73c2a4a373579f07df9d'},
 };
 const templates:any={};
 for(const [kind,expected]of Object.entries(baselines)){
  const stack='AdaptiveRhoPlatform-dev-'+kind;resource=stack;
  const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
  assert.equal(state.StackStatus,recovery&&kind==='ExecutionPlane'?'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  const raw=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original'],env).TemplateBody;
  const template=typeof raw==='string'?JSON.parse(raw):raw;assert.equal(hash(template),expected.hash,'live template drift');assert.deepEqual(template,load(expected.path));
  if(kind==='ExecutionPlane')assertScientificVersionStartPoliciesV2(template);
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries;
  assert.equal(resources.length,Object.keys(template.Resources).length);templates[kind]=template;
  checkpoint(kind,{state,templateHash:hash(template),resources});
 }
 resource='adaptive-rho-dev-execution';
 for(const status of ['RUNNING','PENDING'])assert.deepEqual(operator(['ecs','list-tasks','--cluster',resource,'--desired-status',status]).taskArns,[]);
 for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion']){
  resource=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`;
  assert.deepEqual(operator(['stepfunctions','list-executions','--state-machine-arn',resource,'--status-filter','RUNNING']).executions,[]);
 }
 const get=(pk:string,sk:string)=>{resource=`adaptive-rho-dev-control-metadata/${pk}/${sk}`;return operator(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item;};
 assert.equal(get('EXECUTION_GLOBAL','CAPACITY')?.active?.N,'0');checkpoint('idle',{ecsRunning:0,ecsPending:0,workflowsRunning:0,globalActive:0});
 const previous=get('SCIENTIFIC_CAMPAIGN#'+manifest.oldCampaign,'STATE');assert(previous?.canonical?.S);
 assert.equal(contentHash(Buffer.from(previous.canonical.S)),previous.digest.S);
 const old=JSON.parse(previous.canonical.S);assert.equal(old.state.cancelled,true);assert.equal(old.state.reservedMicroUsd,973440);
 checkpoint('old-campaign-cancelled',previous);
 assert.equal(get('SCIENTIFIC_CAMPAIGN#'+manifest.campaign,'STATE'),undefined);
 assert.equal(get('ADMISSION#'+manifest.campaign,'STATE'),undefined);checkpoint('new-campaign-unregistered',{campaign:manifest.campaign});
 const versions:any={};
 for(const [kind,last]of Object.entries({Validator:1,Finalizer:2,Observer:1,Dispatcher:3,Controller:2})){
  resource=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${kind.toLowerCase()}`;
  const list=operator(['lambda','list-versions-by-function','--function-name',resource]).Versions;
  const numbers=list.map((v:any)=>v.Version).filter((v:string)=>v!=='$LATEST').map(Number);assert(numbers.length);assert.equal(Math.max(...numbers),last,'unexpected version inventory');
  const expected=templates.ExecutionPlane.Resources[`ScientificV2${kind}Function`].Properties;
  const live=operator(['lambda','get-function','--function-name',resource,'--query','{Configuration:Configuration,Concurrency:Concurrency,ImageUri:Code.ResolvedImageUri}']);
  assert.equal(live.Configuration.State,'Active');assert.equal(live.Configuration.LastUpdateStatus,'Successful');
  assert.deepEqual(live.Configuration.Environment?.Variables,expected.Environment.Variables);
  assert.equal(live.Concurrency?.ReservedConcurrentExecutions,expected.ReservedConcurrentExecutions);
  versions[kind]={versions:list,live};checkpoint(kind+'-versions',versions[kind]);
 }
 for(const [logical,last]of Object.entries({ScientificV2FinalizerCompanion:1,ScientificV2ObserverWorkflow:1,ScientificV2LaunchWorkflow:2})){
  const expected=templates.ExecutionPlane.Resources[logical].Properties;
  resource=`arn:aws:states:us-east-1:${account}:stateMachine:${expected.StateMachineName}`;
  const list=operator(['stepfunctions','list-state-machine-versions','--state-machine-arn',resource]).stateMachineVersions;
  assert(list.length);assert.equal(Math.max(...list.map((v:any)=>Number(v.stateMachineVersionArn.split(':').at(-1)))),last);
  const live=operator(['stepfunctions','describe-state-machine','--state-machine-arn',resource]);
  assert.equal(live.status,'ACTIVE');assert.equal(live.type,'STANDARD');assert.deepEqual(JSON.parse(live.definition),expected.Definition);
  checkpoint(logical+'-versions',{versions:list,live});
 }
 save('preflight-complete-'+run+'.json',{...evidence,complete:true,completedAt:new Date().toISOString(),publicationOrDeploymentAuthorizedByThisScript:false});
 console.log('Read-only baseline/idle/version preflight PASS; effective publication/deployment rights remain to be checked.');
}
try{main();}catch(e:any){const result={...evidence,complete:false,operation,resource,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-preflight-'+run+'.json',result);console.error(scrub({operation,resource,error:result.error,stopped:true}));process.exitCode=1;}
