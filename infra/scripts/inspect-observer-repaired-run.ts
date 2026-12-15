/** Read-only, exact approved campaign monitor. No callbacks, bodies, task tokens,
 * credentials or execution inputs persisted. No deployment or runtime writes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {identifyScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';

const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const dir=resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/operator');
assert(existsSync(join(dir,'RUN_APPROVAL.md')));
const packet=JSON.parse(readFileSync(join(dir,'packet.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const identity=identifyScientificOperatorPlanV2(packet.plan),campaign=packet.plan.budget.launch.campaignId;
assert.equal(identity.planHash,'sha256:62b88b278bb304d93a1a9e5600a9e797cfb18f9557d20e052df8a399c203de3f');
assert(existsSync(join(dir,'journal',campaign+'.start-parent.ack.json')),'parent has not been verified started');
let operation='local';
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(n:string,v:any){const f=openSync(join(dir,n),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[]){operation=a.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
function history(arn:string){
 const h=cli(['stepfunctions','get-execution-history','--execution-arn',arn,'--no-include-execution-data']);assert(!h.nextToken&&!h.NextToken);
 const events=h.events.map((e:any)=>({id:e.id,time:e.timestamp,type:e.type,state:e.stateEnteredEventDetails?.name??e.stateExitedEventDetails?.name,error:e.taskFailedEventDetails?.error??e.executionFailedEventDetails?.error}));
 const accessDenied=/AccessDenied|not authorized to perform/i.test(JSON.stringify(h));
 return {events,accessDenied};
}
try{
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const parent=cli(['stepfunctions','describe-execution','--execution-arn',identity.executionArn,'--query','{executionArn:executionArn,status:status,startDate:startDate,stopDate:stopDate,error:error}']);
 const ph=history(identity.executionArn);if(ph.accessDenied){save('runtime-access-denied-'+randomUUID()+'.json',{at:new Date().toISOString(),parent,history:ph,stopped:true});throw Error('Runtime AccessDenied detected; no further AWS calls');}
 const get=(pk:string,sk:string)=>cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--consistent-read','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}})]).Item;
 const row=get('SCIENTIFIC_CAMPAIGN#'+campaign,'STATE');assert(row);assert.equal(contentHash(Buffer.from(row.canonical.S)),row.digest.S);
 const snapshot=JSON.parse(row.canonical.S);assert.equal(snapshot.registration.configurationHash,packet.plan.budget.launch.configurationHash);
 const state=snapshot.state;assert.equal(state.campaignId,campaign);assert(state.attempts.length<=8);
 const arns=state.attempts.map((a:any)=>a.taskArn).filter(Boolean);let tasks:any[]=[];
 if(arns.length){const got=cli(['ecs','describe-tasks','--cluster','adaptive-rho-dev-execution','--tasks',...arns]);assert(!got.failures?.length);tasks=got.tasks.map((t:any)=>({taskArn:t.taskArn,lastStatus:t.lastStatus,desiredStatus:t.desiredStatus,createdAt:t.createdAt,startedAt:t.startedAt,stoppedAt:t.stoppedAt,stopCode:t.stopCode,stoppedReason:t.stoppedReason,containers:t.containers.map((c:any)=>({name:c.name,lastStatus:c.lastStatus,exitCode:c.exitCode}))}));}
 const global=get('EXECUTION_GLOBAL','CAPACITY');
 const flows:any[]=[];
 for(const [suffix,prefix]of [['launch','launch-'],['observer','obs-'],['finalizer-companion','fin-']]){
  const expected=new Set(scientificStagesV2.flatMap(stage=>(prefix==='fin-'?['initial','resume'].map(mode=>[campaign,stage,mode]):[[campaign,stage]]).map(parts=>prefix+contentHash(Buffer.from(JSON.stringify(parts))).slice(7))));
  const r=cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${suffix}`]);assert(!r.nextToken&&!r.NextToken);
  for(const item of r.executions.filter((e:any)=>expected.has(e.name))){
   const info:any={...item};if(['FAILED','TIMED_OUT','ABORTED'].includes(item.status)){
    info.history=history(item.executionArn);if(info.history.accessDenied){save('runtime-access-denied-'+randomUUID()+'.json',{at:new Date().toISOString(),parent,child:info,stopped:true});throw Error('Runtime AccessDenied detected; no further AWS calls');}
   }flows.push(info);
  }
 }
 const result={at:new Date().toISOString(),parent,parentHistory:ph.events.slice(-12),campaign,cancelled:state.cancelled,reservedMicroUsd:state.reservedMicroUsd,attempts:state.attempts,tasks,flows,globalActive:Number(global.active.N),readOnly:true,scientificResultsVerified:false};
 save('monitor-'+randomUUID()+'.json',result);console.log(scrub(result));
}catch(e:any){const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED-monitor-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;}
