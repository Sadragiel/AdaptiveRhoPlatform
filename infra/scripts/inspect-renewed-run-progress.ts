/** Read-only progress for the exact approved renewed campaign; no result download. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {identifyScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const dir=resolve(__dirname,'../../artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/operator'),run=randomUUID();
const packet=JSON.parse(readFileSync(join(dir,'packet.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account)),identity=identifyScientificOperatorPlanV2(packet.plan);assert.equal(identity.planHash,packet.planHash);
let operation='local';const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(n:string,v:any){const f=openSync(join(dir,n),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[]){operation=a.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:4e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 const e=cli(['stepfunctions','describe-execution','--execution-arn',identity.executionArn,'--query','{executionArn:executionArn,status:status,startDate:startDate,stopDate:stopDate,input:input,error:error}']);assert.equal(e.executionArn,identity.executionArn);assert.equal(e.input,identity.input);
 const row=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--consistent-read','--key',JSON.stringify({pk:{S:'SCIENTIFIC_CAMPAIGN#'+packet.plan.budget.launch.campaignId},sk:{S:'STATE'}})]).Item;
 assert.equal(contentHash(Buffer.from(row.canonical.S)),row.digest.S);const snap=JSON.parse(row.canonical.S);assert.equal(snap.registration.configurationHash,packet.plan.budget.launch.configurationHash);
 const taskArns=snap.state.attempts.map((a:any)=>a.taskArn).filter(Boolean);assert(taskArns.length<=8);
 const tasks=taskArns.length?cli(['ecs','describe-tasks','--cluster','adaptive-rho-dev-execution','--tasks',...taskArns]):{tasks:[],failures:[]};assert(!tasks.failures?.length);
 const history=cli(['stepfunctions','get-execution-history','--execution-arn',identity.executionArn,'--no-include-execution-data','--reverse-order','--max-items','20']);
 const recentEvents=history.events.map((h:any)=>({id:h.id,time:h.timestamp,type:h.type,state:h.stateEnteredEventDetails?.name??h.stateExitedEventDetails?.name,error:h.taskFailedEventDetails?.error??h.executionFailedEventDetails?.error}));
 const children=[];
 for(const family of ['launch','observer','finalizer-companion']){
  const list=cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${family}`,'--max-items','12']);
  children.push(...list.executions.filter((x:any)=>Date.parse(x.startDate)>=Date.parse(e.startDate)).map((x:any)=>({family,arn:x.executionArn,name:x.name,status:x.status,startDate:x.startDate,stopDate:x.stopDate})));
 }
 const result={at:new Date().toISOString(),execution:{arn:e.executionArn,status:e.status,startDate:e.startDate,stopDate:e.stopDate,error:e.error},cancelled:snap.state.cancelled,reservedMicroUsd:snap.state.reservedMicroUsd,attempts:snap.state.attempts.map((a:any)=>({id:a.id,stage:a.stage,taskArn:a.taskArn,stopped:a.stopped})),tasks:tasks.tasks.map((t:any)=>({arn:t.taskArn,lastStatus:t.lastStatus,desiredStatus:t.desiredStatus,createdAt:t.createdAt,pullStartedAt:t.pullStartedAt,pullStoppedAt:t.pullStoppedAt,startedAt:t.startedAt,stoppingAt:t.stoppingAt,stoppedAt:t.stoppedAt,stopCode:t.stopCode,stoppedReason:t.stoppedReason,containers:t.containers.map((c:any)=>({name:c.name,lastStatus:c.lastStatus,exitCode:c.exitCode,reason:c.reason}))})),recentEvents,children,readOnly:true};save('progress-'+run+'.json',result);console.log(scrub(result));
}catch(e:any){const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-progress-'+run+'.json',failure);console.error(scrub(failure));process.exitCode=1;}
