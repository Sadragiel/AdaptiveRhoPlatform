/** Point-in-time read-only inspection, NOT an atomic lock or launch approval.
 * Fail on first API error; never retry with another principal. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const campaign='v2-2052a968de7945709eff79a559fd1fe0';
const directory=resolve(__dirname,'../../artifacts/step14b/idle-readiness-'+randomUUID());mkdirSync(directory);
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
let operation='local';
function read(args:string[]){operation=args.slice(0,2).join(':');const output=execFileSync('aws',[
 ...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',timeout:30000,maxBuffer:2e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
 // Successful GetItem without an Item can produce no CLI output. Require an
 // explicit projection yielding an object so absence is represented as {}.
 return JSON.parse(output);}
try{
 console.log(scrub({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);assert.equal(identity.Account,account);
 assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const startedAt=new Date().toISOString();
 for(const status of ['RUNNING','PENDING']){
  const result=read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);
  save('ecs-'+status+'.json',result);assert(Array.isArray(result.taskArns));assert.equal(result.taskArns.length,0,'Active ECS tasks: stop and review');
 }
 // Exact names from recorded R3 templates; not a claim to discover all account workflows.
 for(const suffix of ['execution-smoke','scientific-finalizer-companion','scientific-observer','scientific-launch','experiment','control-smoke','scientific-v2']){
  const name='adaptive-rho-dev-'+suffix;
  const result=read(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${name}`,'--status-filter','RUNNING']);
  save(name+'.json',result);assert(Array.isArray(result.executions));assert.equal(result.executions.length,0,'Active workflow: stop and review');
 }
 for(const [prefix,sk]of [['SCIENTIFIC_CAMPAIGN','STATE'],['ADMISSION','STATE'],['SCIENTIFIC_VALIDATOR_GRANT','VALIDATOR_GRANT'],['SCIENTIFIC_OBSERVER_GRANT','OBSERVER_GRANT'],['SCIENTIFIC_LAUNCH_GRANT','LAUNCH_GRANT']]){
  const result=read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+'#'+campaign},sk:{S:sk}}),'--consistent-read','--projection-expression','pk,sk','--query','{Item: Item}']);
  save(prefix+'.json',result);assert(!result.Item,'Campaign row already exists: reconcile before any writes');
 }
 const result={startedAt,completedAt:new Date().toISOString(),campaign,readOnly:true,
  inspectedClusterIdle:true,sevenKnownWorkflowsIdle:true,fiveCampaignRowsAbsent:true,
  atomicSnapshot:false,fullPreflightComplete:false,launchAuthorized:false};
 save('complete.json',result);console.log(scrub(result));
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
