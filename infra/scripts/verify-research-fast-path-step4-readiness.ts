/** Final read-only readiness snapshot for simplified-plan Step 4.
 * It does not materialize a runtime window, route, campaign, funding, or start. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,S3Client} from '@aws-sdk/client-s3';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',campaign='v2-adaptive-e2e-20261009125600';
const base='artifacts/research-fast-path/20261009-simplified-path';
const out=join(root,base,'step4-final-readiness-20261011');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const canonical=(value:unknown)=>JSON.stringify(value,null,2)+'\n';
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,
 '--output','json','--no-cli-pager'],{encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,
 stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};};
const get=(pk:string,sk:string)=>cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata',
 '--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read','--query','{Item: Item}']).Item;
const templateHash=(stack:string)=>{const body=cli(['cloudformation','get-template','--stack-name',stack,
 '--template-stage','Original']).TemplateBody;return sha(JSON.stringify(typeof body==='string'?JSON.parse(body):body));};

async function main(){
 const caller=cli(['sts','get-caller-identity']);assert.equal(caller.Account,account);
 assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const expectedStacks={
  'AdaptiveRhoPlatform-dev-ExecutionPlane':'sha256:af21bf6cf390aa64d94a3ffc7f40834b9854e2eee24e94491c068f154c9dd1df',
  'AdaptiveRhoPlatform-dev-ControlPlane':'sha256:1829a9d7c65ac5776554e6d43ef4331c90cbd569e7e43334acded07a3c10ea5f'};
 const stacks=[];
 for(const [name,expected] of Object.entries(expectedStacks)){
  const state=cli(['cloudformation','describe-stacks','--stack-name',name]).Stacks[0];
  assert.equal(state.StackStatus,'UPDATE_COMPLETE');const observed=templateHash(name);assert.equal(observed,expected);
  stacks.push({name,status:state.StackStatus,templateSha256:observed});
 }
 const ecs:any={};for(const status of ['RUNNING','PENDING']){const r=cli(['ecs','list-tasks','--cluster',
  'adaptive-rho-dev-execution','--desired-status',status]);assert.deepEqual(r.taskArns,[]);assert(!r.nextToken);ecs[status]=0;}
 const workflows:any={};for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2',
  'scientific-launch','scientific-observer','scientific-finalizer-companion']){
  const r=cli(['stepfunctions','list-executions','--state-machine-arn',
   `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']);
  assert.deepEqual(r.executions,[]);assert(!r.nextToken);workflows[suffix]=0;
 }
 const global=get('EXECUTION_GLOBAL','CAPACITY');assert.equal(global?.active?.N,'0');
 const absent=[];for(const [prefix,sk] of [['SCIENTIFIC_CAMPAIGN','STATE'],['ADMISSION','STATE'],
  ['SCIENTIFIC_VALIDATOR_GRANT','VALIDATOR_GRANT'],['SCIENTIFIC_OBSERVER_GRANT','OBSERVER_GRANT'],
  ['SCIENTIFIC_LAUNCH_GRANT','LAUNCH_GRANT']]){assert.equal(get(`${prefix}#${campaign}`,sk)==null,true);absent.push(`${prefix}/${sk}`);}
 assert.equal(get(`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`,'BINDING')==null,true);absent.push('SCIENTIFIC_UPSTREAM_RUNTIME/BINDING');
 const month=get('MONTH#2026-10','EXECUTION_RESERVATIONS'),reserved=Number(month?.reserved_micro_usd?.N??'0');
 assert.equal(reserved,832440);const cap=Number(month?.cap_micro_usd?.N??'4000000');assert(reserved+999440<=cap);
 const watchdog=get('WATCHDOG','HEALTH'),last=Number(watchdog?.last_success?.N??'0'),now=Math.floor(Date.now()/1000);
 assert(last<=now&&now-last<=90,'watchdog health is stale');
 const scientificFunctions=['validator:5','finalizer:6','controller:6','observer:5','dispatcher:7'];
 const functions=[];for(const value of scientificFunctions){const [name,version]=value.split(':');
  const arn=`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-${name}:${version}`;
  const f=cli(['lambda','get-function','--function-name',arn]).Configuration;
  assert.equal(f.FunctionArn,arn);assert.equal(f.Version,version);assert.equal(f.State,'Active');
  const concurrency=cli(['lambda','get-function-concurrency','--function-name',`adaptive-rho-dev-scientific-${name}`]);
  assert.equal(concurrency.ReservedConcurrentExecutions,1);functions.push({name,version,state:f.State,reservedConcurrency:1});
 }
 const stateMachines=['scientific-finalizer-companion:5','scientific-observer:5','scientific-launch:6'];
 const qualifiedWorkflows=[];for(const value of stateMachines){const split=value.lastIndexOf(':'),name=value.slice(0,split),version=value.slice(split+1);
  const arn=`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${name}:${version}`;
  const s=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(s.status,'ACTIVE');
  qualifiedWorkflows.push({name,version,status:s.status});
 }
 const ack=JSON.parse(readFileSync(join(root,base,'step4-launch-plan-20261010/publication-ack.json'),'utf8'));
 const credentials=cli(['configure','export-credentials','--format','process']);
 const s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:credentials.AccessKeyId,
  secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken},
  requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
 let launchPlan;
 try{const result=await s3.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${account}-${region}`,
   Key:ack.key,VersionId:ack.versionId}));assert(result.Body);const bytes=Buffer.from(await result.Body.transformToByteArray());
  assert.equal(result.VersionId,ack.versionId);assert.equal(bytes.length,ack.bytes);assert.equal(sha(bytes),ack.sha256);
  launchPlan={key:ack.key,versionId:ack.versionId,bytes:bytes.length,sha256:sha(bytes)};
 }finally{s3.destroy();}
 const budgets=[];for(const [name,limit] of [['AdaptiveRhoPlatform-Monthly-20USD',20],['adaptive-rho-dev-monthly-5usd',8]] as const){
  const b=cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget;
  assert.equal(Number(b.BudgetLimit.Amount),limit);const age=Math.floor((Date.now()-Date.parse(b.LastUpdatedTime))/1000);
  assert(age>=0&&age<=86400);const actual=Number(b.CalculatedSpend.ActualSpend.Amount);
  assert(actual+((reserved+999440)/1_000_000)<limit);budgets.push({name,limitUsd:limit,actualUsd:actual,
   forecastUsd:b.CalculatedSpend.ForecastedSpend?Number(b.CalculatedSpend.ForecastedSpend.Amount):null,lastUpdatedTime:b.LastUpdatedTime,ageSeconds:age});
 }
 const evidence={schemaVersion:'research-fast-path.step4-final-readiness.1',observedAt:new Date().toISOString(),
  campaign,callerRole:'AdaptiveRhoPlatformDeploymentRole',stacks,ecs,workflows,globalCapacityActive:0,
  absentRows:absent,monthly:{month:'2026-10',reservedMicroUsd:reserved,capMicroUsd:cap,
   proposedAdmissionMicroUsd:999440,withinCap:true},watchdog:{lastSuccess:last,ageSeconds:now-last},
  scientificFunctions,functions,qualifiedWorkflows,launchPlan,budgets,awsWrites:0,
  runtimeWindowMaterialized:false,routingWritten:false,campaignRegistered:false,fundingWritten:false,workflowStarted:false};
 const redacted=canonical(evidence).replaceAll(account,'<ACCOUNT_ID>');assert(!redacted.includes(account));
 const digest=sha(redacted);mkdirSync(out,{recursive:true});const fd=openSync(join(out,digest.slice(7)+'.json'),'wx',0o600);
 try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({status:'PASS',evidenceSha256:digest,directory:out,...evidence,callerRole:undefined},null,2));
}
main().catch(error=>{console.error(error?.stderr?.toString()||error);process.exitCode=1;});
