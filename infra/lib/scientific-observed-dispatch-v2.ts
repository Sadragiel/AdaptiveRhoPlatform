import {SendMessageCommand,type SQSClient} from '@aws-sdk/client-sqs';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {SFNClient} from '@aws-sdk/client-sfn';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {bindObserverTimingV2} from './scientific-observer-timing-v2.js';
import {startScientificObserverV2} from './scientific-observer-start-v2.js';
import {parseScientificWorkV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import type {ObserverBudgetV2} from './scientific-observer-budget-v2.js';
import type {ObserverRequestV2} from './scientific-observer-handler-v2.js';

interface Scope {account:string;campaignId:string;configurationHash:string;queues:Record<ScientificStageV2,string>;}
interface Ports {
 bind(body:string,stage:ScientificStageV2,executionArn:string,enteredAt:number,signal:AbortSignal):Promise<{parentDeadline:number;campaignDeadline:number}>;
 start(request:ObserverRequestV2,signal:AbortSignal):Promise<{executionArn:string}>;
 enqueue(queue:string,body:string,signal:AbortSignal):Promise<{MessageId?:string}>;
}
/** Trusted parent delivery only. Immutable timing insertion is the single-use
 * dispatch claim. If ANY result is uncertain, do not enqueue/restart on replay.
 * This deliberately sacrifices automatic recovery for bounded launch counts.
 */
export async function dispatchObservedScientificStageV2(scope:Scope,event:any,ports:Ports,
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 const host=structuredClone(scope),input=structuredClone(event);
 if(!input||Object.keys(input).sort().join(',')!=='enteredTime,executionArn,work'
  ||typeof input.enteredTime!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(input.enteredTime))throw Error('invalid dispatch context');
 const enteredAt=Math.floor(Date.parse(input.enteredTime)/1000);
 const body=JSON.stringify(input.work),work=parseScientificWorkV2(body,input.work?.task_class),stage=work.task_class;
 if(work.experiment_id!==host.campaignId||work.configuration_hash!==host.configurationHash
  ||!/^[0-9]{12}$/.test(host.account)||typeof input.executionArn!=='string'
  ||!input.executionArn.startsWith(`arn:aws:states:us-east-1:${host.account}:execution:adaptive-rho-dev-scientific-v2:`)
  ||host.queues[stage]!==`https://sqs.us-east-1.amazonaws.com/${host.account}/adaptive-rho-dev-scientific-v2-${stage}`)
  throw Error('dispatch scope mismatch');
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||!Number.isSafeInteger(enteredAt)||enteredAt<1||now<enteredAt||now-enteredAt>30)throw Error('dispatch admission expired');};
 active();
 const timing=await ports.bind(body,stage,input.executionArn,enteredAt,signal);active();
 const observer=await ports.start({body,stage,executionArn:input.executionArn,
  parentDeadline:timing.parentDeadline,campaignDeadline:timing.campaignDeadline},signal);active();
 if(!observer.executionArn.startsWith(`arn:aws:states:us-east-1:${host.account}:execution:adaptive-rho-dev-scientific-observer:`))throw Error('observer start unconfirmed');
 const sent=await ports.enqueue(host.queues[stage],body,signal);
 if(!sent.MessageId)throw Error('queue dispatch unconfirmed; reconcile, never resend');
 return {dispatched:true}; // Not a stage result or callback acknowledgement.
}

export function observedDispatchPortsV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient;sqs:SQSClient},
 store:Pick<ScientificCampaignStoreV2,'inspect'|'inspectWorkflow'>,plan:ObserverBudgetV2,availableMicroUsd:number,
 clock=()=>Math.floor(Date.now()/1000)):Ports {
 const p=structuredClone(plan);
 return {
  bind:(body,stage,arn,entered,signal)=>bindObserverTimingV2(clients.ddb,store,body,stage,arn,entered,signal,clock),
  start:(request,signal)=>startScientificObserverV2(clients,store,request,p,availableMicroUsd,signal,clock),
  enqueue:async(queue,body,signal)=>{
   if(await clients.sqs.config.region()!=='us-east-1'||await clients.sqs.config.maxAttempts()!==1)throw Error('invalid dispatch SQS SDK');
   signal.throwIfAborted();return clients.sqs.send(new SendMessageCommand({QueueUrl:queue,MessageBody:body}),{abortSignal:signal});
  }
 };
}
