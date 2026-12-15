import type {Context} from 'aws-lambda';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {SFNClient} from '@aws-sdk/client-sfn';
import {SQSClient} from '@aws-sdk/client-sqs';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {parseObserverHostPinsV2,type ObserverHostPinsV2} from './scientific-observer-host-v2.js';
import {dispatchObservedScientificStageV2,observedDispatchPortsV2} from './scientific-observed-dispatch-v2.js';
import {scientificStagesV2,type ScientificStageV2} from './scientific-work-contract-v2.js';

export interface DispatcherPinsV2 {dispatcherArn:string;observer:ObserverHostPinsV2;}
export function parseDispatcherPinsV2(encoded:string|undefined):DispatcherPinsV2 {
 try {
  if(!encoded||Buffer.byteLength(encoded)>4096)throw Error('missing pins');
  const p=JSON.parse(encoded);
  if(!p||Object.keys(p).sort().join(',')!=='dispatcherArn,observer')throw Error('invalid pins');
  const observer=parseObserverHostPinsV2(JSON.stringify(p.observer));
  if(typeof p.dispatcherArn!=='string'||!new RegExp(`^arn:aws:lambda:us-east-1:${observer.account}:function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*$`).test(p.dispatcherArn))throw Error('invalid version');
  return {dispatcherArn:p.dispatcherArn,observer};
 }catch{throw Error('invalid immutable scientific dispatcher pins');}
}
type Services={ports:ReturnType<typeof observedDispatchPortsV2>;close():void};
function services(p:DispatcherPinsV2,clock:()=>number):Services {
 const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}};
 const raw=new DynamoDBClient(options),doc=DynamoDBDocumentClient.from(raw),sfn=new SFNClient(options),sqs=new SQSClient(options);
 return {ports:observedDispatchPortsV2({ddb:doc,sfn,sqs},new ScientificCampaignStoreV2(doc,'adaptive-rho-dev-control-metadata',clock),
  p.observer.observerPlan,p.observer.availableMicroUsd,clock),close(){raw.destroy();sfn.destroy();sqs.destroy();}};
}
/** No implicit grant, worker start or queue deletion. Restrict invocation to the
 * parent workflow in IAM; invocation data alone is not proof of its origin. */
export function makeScientificDispatcherHostV2(pins:DispatcherPinsV2,
 createServices:(p:DispatcherPinsV2,clock:()=>number)=>Services=services,
 clock=()=>Math.floor(Date.now()/1000)) {
 const p=parseDispatcherPinsV2(JSON.stringify(pins));
 const queues=Object.fromEntries(scientificStagesV2.map(stage=>[stage,
  `https://sqs.us-east-1.amazonaws.com/${p.observer.account}/adaptive-rho-dev-scientific-v2-${stage}`])) as Record<ScientificStageV2,string>;
 return async(event:unknown,context:Context)=>{
  let bound:Services|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  const abort=new AbortController(),failure='scientific dispatch unconfirmed; reconcile before retry';
  try {
   const remaining=context.getRemainingTimeInMillis();
   if(context.invokedFunctionArn!==p.dispatcherArn||!Number.isSafeInteger(remaining)||remaining<5000)throw Error('invalid dispatcher invocation');
   timer=setTimeout(()=>abort.abort(),Math.min(29000,remaining-1000));
   // Lazy clients: event/scope/time validation must pass before construction.
   const get=()=>bound??=(createServices(structuredClone(p),clock));
   const result=await dispatchObservedScientificStageV2({...p.observer,queues},event,{
    bind:(...args)=>get().ports.bind(...args),start:(...args)=>get().ports.start(...args),
    enqueue:(...args)=>get().ports.enqueue(...args)},abort.signal,clock);
   abort.signal.throwIfAborted();return result;
  }catch{throw Error(failure);}
  finally{if(timer)clearTimeout(timer);abort.abort();try{bound?.close();}catch{throw Error(failure);}}
 };
}
