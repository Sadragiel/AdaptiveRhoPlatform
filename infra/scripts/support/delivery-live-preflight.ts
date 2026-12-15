import assert from 'node:assert/strict';
import { DeliveryHelperApproval, DeliveryCliRunner, verifyDeliveryHelper } from './delivery-cli.js';
import { DeliveryProbePlan } from '../../lib/delivery-probe.js';
import { executionSmokeQueueUrl } from '../../lib/execution-smoke-route.js';
import { DeliveryLaunchEvidence } from './delivery-submit.js';
import { estimateEnvelope, ExecutionEnvelope, RateSnapshot } from '../../lib/execution-envelope.js';
const flags=['--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-paginate'];
/** Exact decimal conversion; never silently round an unknown billing amount. */
export function usdMicros(value: unknown): number {
  assert.equal(typeof value,'string');assert.match(value as string,/^\d+(?:\.\d{1,6})?$/);
  const [whole,fraction='']=(value as string).split('.');const n=Number(whole)*1000000+Number(fraction.padEnd(6,'0'));
  assert.ok(Number.isSafeInteger(n)&&n>=0);return n;
}
/** All ports are read-only CLI calls. No synthetic defaults for unavailable budget,
 * counters or alarms. The observation start timestamp covers ALL reads.
 */
export async function readDeliveryLaunchEvidence(plan:DeliveryProbePlan,approval:DeliveryHelperApproval,
  envelope:ExecutionEnvelope,rates:RateSnapshot,run:DeliveryCliRunner,clock:()=>number):Promise<DeliveryLaunchEvidence>{
  const observedAt=clock(),account=approval.accountId;
  assert.ok(Number.isSafeInteger(observedAt)&&observedAt>0&&observedAt+900<=plan.expiresAt,'insufficient launch window');
  estimateEnvelope(envelope,rates,observedAt);
  assert.equal(envelope.imageDigest,plan.imageDigest);assert.equal(envelope.maxTaskStarts,2);
  assert.equal(envelope.maxConcurrentTasks,2);assert.equal(envelope.vcpu,1);assert.equal(envelope.memoryGiB,2);
  await verifyDeliveryHelper(plan,approval,run);
  const json=async(args:string[],profile='adaptive-rho-deploy')=>{
    const output=await run([...args,...flags.map(x=>x==='adaptive-rho-deploy'?profile:x)]);
    if(!output.trim()&&args[0]==='dynamodb'&&args[1]==='get-item')return {};
    return JSON.parse(output);
  };
  const get=async(pk:string,sk:string,projection:string)=>{
    const r=await json(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata',
      '--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--projection-expression',projection,'--consistent-read']);
    return r.Item;
  };
  // Only GetItem may legitimately print no body for an absent row.
  const admission=await get(`ADMISSION#${plan.experimentId}`,'STATE','starts');
  const metadata=await get(`EXPERIMENT#${plan.experimentId}`,'METADATA','configuration_hash');
  const probe=await get(`PROBE#${plan.experimentId}`,'DELIVERY','plan_hash');
  assert.equal(admission,undefined,'identity already consumed');assert.equal(metadata,undefined,'identity already consumed');
  assert.equal(probe,undefined,'probe identity already consumed');
  const number=(v:any)=>{assert.match(v?.N??'',/^\d+$/);const n=Number(v.N);assert.ok(Number.isSafeInteger(n));return n;};
  const global=await get('EXECUTION_GLOBAL','CAPACITY','active');
  const month=new Date(observedAt*1000).toISOString().slice(0,7);
  const reserved=await get(`MONTH#${month}`,'EXECUTION_RESERVATIONS','reserved_micro_usd');
  const watchdog=await get('WATCHDOG','HEALTH','last_success');
  const cluster=await json(['ecs','describe-clusters','--clusters','adaptive-rho-dev-execution']);
  assert.equal(cluster.clusters?.length,1);assert.ok(!cluster.failures?.length);
  for(const key of ['runningTasksCount','pendingTasksCount','activeServicesCount'])assert.equal(cluster.clusters[0][key],0);
  const definition=await json(['ecs','describe-task-definition','--task-definition',
    `arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:7`]);
  const task=definition.taskDefinition;assert.equal(task?.status,'ACTIVE');assert.equal(task.revision,7);
  assert.equal(task.cpu,'1024');assert.equal(task.memory,'2048');assert.equal(task.containerDefinitions?.length,1);
  assert.equal(task.containerDefinitions[0].image,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${plan.imageDigest}`);
  assert.equal(task.containerDefinitions[0].readonlyRootFilesystem,true);assert.equal(task.containerDefinitions[0].user,'65532:65532');
  const queue=await json(['sqs','get-queue-attributes','--queue-url',executionSmokeQueueUrl(account),
    '--attribute-names','ApproximateNumberOfMessages','ApproximateNumberOfMessagesNotVisible','ApproximateNumberOfMessagesDelayed']);
  const queueIdle=['ApproximateNumberOfMessages','ApproximateNumberOfMessagesNotVisible','ApproximateNumberOfMessagesDelayed']
    .every(k=>queue.Attributes?.[k]==='0');
  const names=['watchdog-errors','coordinator-errors','reconciler-errors','smoke-dlq'].map(s=>`adaptive-rho-dev-execution-${s}`);
  const alarms=await json(['cloudwatch','describe-alarms','--alarm-names',...names]);
  assert.equal(alarms.MetricAlarms?.length,4);assert.equal(new Set(alarms.MetricAlarms.map((a:any)=>a.AlarmName)).size,4);
  assert.ok(alarms.MetricAlarms.every((a:any)=>names.includes(a.AlarmName)));
  const budget=(await json(['budgets','describe-budget','--account-id',account,
    '--budget-name','AdaptiveRhoPlatform-Monthly-20USD'],'adaptive-rho-source')).Budget;
  assert.equal(budget?.TimeUnit,'MONTHLY');assert.equal(budget.BudgetLimit.Unit,'USD');
  const actual=budget.CalculatedSpend?.ActualSpend,forecast=budget.CalculatedSpend?.ForecastedSpend;
  assert.equal(actual?.Unit,'USD');assert.equal(forecast?.Unit,'USD');
  // Budget backend data can lag; reject missing/future/>24h-old values, retain
  // conservative application headroom. This does not turn AWS Budget into a cap.
  const updated=Date.parse(budget.LastUpdatedTime)/1000;
  assert.ok(Number.isFinite(updated)&&updated<=clock()&&clock()-updated<=86400,'budget data missing or too old');
  return {observedAt,identityUnused:true,helperVerified:true,globalActive:number(global?.active),queueIdle,
    alarmsHealthy:alarms.MetricAlarms.every((a:any)=>a.StateValue==='OK'),watchdogAt:number(watchdog?.last_success),
    monthlyReservedMicroUsd:number(reserved?.reserved_micro_usd),actualMicroUsd:usdMicros(actual.Amount),
    forecastMicroUsd:usdMicros(forecast.Amount),budgetLimitMicroUsd:usdMicros(budget.BudgetLimit.Amount),
    rateValidUntil:rates.validUntilEpochSeconds};
}
