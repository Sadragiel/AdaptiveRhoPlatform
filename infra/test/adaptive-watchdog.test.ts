import assert from 'node:assert/strict';
import test from 'node:test';
import type {ECSClient} from '@aws-sdk/client-ecs';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {watchdogTick,type DurableAdmission} from '../lib/durable-execution.js';
import {mixedAdaptiveWatchdogTick,advertiseAdaptiveWatchdogReady} from '../lib/adaptive-watchdog.js';

function fixture(){
 const account='0'.repeat(12),cluster=`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,arn=cluster.replace(':cluster/',':task/')+'/'+'a'.repeat(32);
 const events:string[]=[],task={taskArn:arn,clusterArn:cluster,taskDefinitionArn:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,
  tags:[{key:'AdaptiveCampaignId',value:'test-campaign'},{key:'AdaptiveAttemptId',value:'test-attempt'}]};
 const ecs={send:async(c:any)=>{if(c.constructor.name==='ListTasksCommand')return {taskArns:c.input.desiredStatus==='RUNNING'?[arn]:[]};
  if(c.constructor.name==='DescribeTasksCommand')return {tasks:[task]};throw Error('unexpected legacy stop');}} as unknown as ECSClient;
 const ledger={activeAdmissions:async()=>[],recordHeartbeat:async()=>{events.push('heartbeat');}} as unknown as DurableAdmission;
 const existing={epoch:async()=>{throw Error('must not use epoch handler');},scientific:async()=>{throw Error('must not use fixed-two handler');}};
 return {cluster,arn,task,ecs,ledger,existing,events};
}
test('old watchdog refuses adaptive tasks without handler and cannot announce health',async()=>{
 const f=fixture();await assert.rejects(watchdogTick(f.ecs,f.ledger,f.cluster,1000));assert.deepEqual(f.events,[]);
 f.task.tags=[];await assert.rejects(watchdogTick(f.ecs,f.ledger,f.cluster,1000));assert.deepEqual(f.events,[]);
});
test('complete mixed inventory reconciles adaptive owner before advertising readiness',async()=>{
 const f=fixture();const result=await mixedAdaptiveWatchdogTick(f.ecs,f.ledger,f.cluster,1000,{reconcile:async(c,t,arn)=>{
  assert.equal(c,'test-campaign');assert.equal(t,'test-attempt');assert.equal(arn,f.arn);f.events.push('adaptive');return 'STOP_REQUESTED';}},
  new AbortController().signal,f.existing,async()=>{f.events.push('adaptive-ready');});
 assert.deepEqual(f.events,['adaptive','heartbeat','adaptive-ready']);assert.deepEqual(result.stopRequested,[f.arn]);
});
test('incomplete tags or failed reconciliation withholds both health indicators',async()=>{
 const f=fixture(),signal=new AbortController().signal;f.task.tags=[];
 await assert.rejects(mixedAdaptiveWatchdogTick(f.ecs,f.ledger,f.cluster,1000,{reconcile:async()=>{throw Error('uncertain');}},signal,f.existing,async()=>{f.events.push('bad');}));
 assert.deepEqual(f.events,[]);
});
test('adaptive readiness has its own timestamp and is conditional on complete same-tick heartbeat',async()=>{
 const calls:any[]=[],ddb={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{calls.push(c.input);}} as unknown as DynamoDBDocumentClient;
 await advertiseAdaptiveWatchdogReady(ddb,'adaptive-rho-dev-control-metadata',1000,new AbortController().signal);
 assert.equal(calls[0].ConditionExpression,'last_success = :now');assert.match(calls[0].UpdateExpression,/adaptive_last_success/);
 assert.equal(calls[0].ExpressionAttributeValues[':version'],'14B.adaptive-watchdog.1');
 await assert.rejects(advertiseAdaptiveWatchdogReady(ddb,'foreign-table',1000,new AbortController().signal));assert.equal(calls.length,1);
});
