import assert from 'node:assert/strict';
import test from 'node:test';
import {readDeliveryLaunchEvidence,usdMicros} from '../scripts/support/delivery-live-preflight.js';
import {probePlanHash,DeliveryProbePlan} from '../lib/delivery-probe.js';
import {ExecutionEnvelope} from '../lib/execution-envelope.js';
const now=1789150000,account='000000000000';
const plan:DeliveryProbePlan={version:'14B.delivery.1',experimentId:'step14b-delivery-20260911-local001',
  configurationHash:`sha256:${'a'.repeat(64)}`,imageDigest:`sha256:${'b'.repeat(64)}`,expiresAt:now+3600};
const approval={accountId:account,planHash:probePlanHash(plan),codeSha256:`${'c'.repeat(43)}=`};
const envelope:ExecutionEnvelope={version:'14A.1',environment:'dev',region:'us-east-1',imageDigest:plan.imageDigest,
  maxTaskStarts:2,maxConcurrentTasks:2,vcpu:1,memoryGiB:2,taskDeadlineSeconds:300,stopGraceSeconds:60,
  overheadMicroUsd:100000,maximumMicroUsd:1000000};
const rates={id:'fixture',validUntilEpochSeconds:now+10000,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2};
function fixture(){const calls:string[][]=[];let change=(operation:string,value:any)=>value;
  const run=async(a:string[])=>{calls.push(a);let value:any;switch(a[1]){
    case 'get-caller-identity':value={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/test`};break;
    case 'get-function-configuration':value={FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-delivery-probe`,
      CodeSha256:approval.codeSha256,State:'Active',LastUpdateStatus:'Successful',Runtime:'nodejs22.x',Timeout:60,MemorySize:256,
      Role:`arn:aws:iam::${account}:role/adaptive-rho-dev-delivery-probe`,Environment:{Variables:{DELIVERY_PROBE_PLAN:JSON.stringify(plan),
        DELIVERY_PROBE_QUEUE:`https://sqs.us-east-1.amazonaws.com/${account}/adaptive-rho-dev-execution-smoke`}}};break;
    case 'get-function-concurrency':value={ReservedConcurrentExecutions:1};break;
    case 'get-item':{
      const key=JSON.parse(a[a.indexOf('--key')+1]).pk.S;
      assert.ok(!key.startsWith('CALLBACK#'));
      if(key==='EXECUTION_GLOBAL')value={Item:{active:{N:'0'}}};
      else if(key==='WATCHDOG')value={Item:{last_success:{N:String(now)}}};
      else if(key.startsWith('MONTH#'))value={Item:{reserved_micro_usd:{N:'820960'}}};
      else return '';break;}
    case 'describe-clusters':value={clusters:[{runningTasksCount:0,pendingTasksCount:0,activeServicesCount:0}]};break;
    case 'describe-task-definition':value={taskDefinition:{status:'ACTIVE',revision:7,cpu:'1024',memory:'2048',
      containerDefinitions:[{image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${plan.imageDigest}`,
        readonlyRootFilesystem:true,user:'65532:65532'}]}};break;
    case 'get-queue-attributes':value={Attributes:{ApproximateNumberOfMessages:'0',ApproximateNumberOfMessagesNotVisible:'0',ApproximateNumberOfMessagesDelayed:'0'}};break;
    case 'describe-alarms':value={MetricAlarms:['watchdog-errors','coordinator-errors','reconciler-errors','smoke-dlq'].map(n=>({AlarmName:`adaptive-rho-dev-execution-${n}`,StateValue:'OK'}))};break;
    case 'describe-budget':assert.equal(a[a.indexOf('--profile')+1],'adaptive-rho-source');value={Budget:{TimeUnit:'MONTHLY',
      BudgetLimit:{Amount:'20.0',Unit:'USD'},CalculatedSpend:{ActualSpend:{Amount:'0.045',Unit:'USD'},ForecastedSpend:{Amount:'0.099',Unit:'USD'}},
      LastUpdatedTime:new Date(now*1000).toISOString()}};break;
    default:assert.fail(`unexpected operation ${a[1]}`);
  }return JSON.stringify(change(a[1],value));};
  return {calls,read:()=>readDeliveryLaunchEvidence(plan,approval,envelope,rates,run,()=>now),
    change:(fn:typeof change)=>{change=fn;}};
}
test('decimal USD parsing never guesses or rounds unknown amounts',()=>{
  assert.equal(usdMicros('0.045'),45000);assert.equal(usdMicros('20.0'),20000000);
  for(const v of ['1e2','0.0000001','-1',null,'NaN'])assert.throws(()=>usdMicros(v));
});
test('live preflight adapter builds evidence only from scoped read commands',async()=>{
  const f=fixture(),g=await f.read();assert.equal(g.actualMicroUsd,45000);assert.equal(g.forecastMicroUsd,99000);
  assert.equal(g.monthlyReservedMicroUsd,820960);assert.equal(g.identityUnused,true);assert.equal(g.queueIdle,true);
  assert.ok(f.calls.every(a=>!['invoke','start-execution','put-item','update-item'].includes(a[1])));
  const queueRead=f.calls.find(a=>a[1]==='get-queue-attributes')!;
  assert.equal(queueRead[queueRead.indexOf('--queue-url')+1],`https://sqs.us-east-1.amazonaws.com/${account}/adaptive-rho-dev-execution-smoke`);
});
test('unknown or stale budget values refuse evidence',async()=>{
  for(const bad of ['missing','stale']){const f=fixture();f.change((op,v)=>{if(op==='describe-budget'){
    if(bad==='missing')delete v.Budget.CalculatedSpend.ForecastedSpend;
    else v.Budget.LastUpdatedTime=new Date((now-86401)*1000).toISOString();}return v;});await assert.rejects(f.read());}
});
test('non-idle queue is false evidence, while wrong worker image refuses immediately',async()=>{
  const f=fixture();f.change((op,v)=>{if(op==='get-queue-attributes')v.Attributes.ApproximateNumberOfMessages='1';return v;});
  assert.equal((await f.read()).queueIdle,false);
  const g=fixture();g.change((op,v)=>{if(op==='describe-task-definition')v.taskDefinition.containerDefinitions[0].image='foreign';return v;});
  await assert.rejects(g.read());assert.equal(g.calls.at(-1)![1],'describe-task-definition');
});
