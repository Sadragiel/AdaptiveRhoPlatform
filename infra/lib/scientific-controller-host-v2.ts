import type {Context} from 'aws-lambda';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {S3Client} from '@aws-sdk/client-s3';import {ECSClient} from '@aws-sdk/client-ecs';
import {priceLaunchAdmissionV2,type LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {scientificControllerRuntimeV2} from './scientific-controller-runtime-v2.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
export function parseControllerPinsV2(encoded:string|undefined):LaunchAdmissionV2{
 try{if(!encoded||Buffer.byteLength(encoded)>4096)throw Error();const p=JSON.parse(encoded);priceLaunchAdmissionV2(p);return p;}catch{throw Error('invalid scientific controller pins');}
}
function services(){
 const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}};
 const raw=new DynamoDBClient(options),ddb=DynamoDBDocumentClient.from(raw),s3=new S3Client(options),ecs=new ECSClient(options);
 return {clients:{ddb,s3,ecs},close(){raw.destroy();s3.destroy();ecs.destroy();}};
}
/** Synchronous workflow-only handler. No SQS trigger or unqualified invocation. */
export function makeScientificControllerHostV2(pins:LaunchAdmissionV2,create=services,
 run=scientificControllerRuntimeV2,clock=()=>Math.floor(Date.now()/1000)){
 const p=parseControllerPinsV2(JSON.stringify(pins));
 return async(event:any,context:Context)=>{
  let bound:ReturnType<typeof services>|undefined,timer:ReturnType<typeof setTimeout>|undefined;const abort=new AbortController();
  try{
   const remaining=context.getRemainingTimeInMillis();if(context.invokedFunctionArn!==p.controllerArn||context.functionVersion!==p.controllerArn.split(':').at(-1)||!Number.isSafeInteger(remaining)||remaining<5000)throw Error('invalid invocation');
   if(!event||Object.keys(event).sort().join(',')!=='index,launchExecutionArn,operation,request'||!event.request||Object.keys(event.request).sort().join(',')!=='body,campaignDeadline,executionArn,parentDeadline,stage')throw Error('invalid event');
   const w=parseScientificWorkV2(event.request.body,event.request.stage);
   if(w.experiment_id!==p.campaignId||w.configuration_hash!==p.configurationHash||event.request.campaignDeadline!==p.deadline||clock()>=p.deadline)throw Error('foreign controller event');
   timer=setTimeout(()=>abort.abort(),Math.min(29000,remaining-1000));bound=create();
   const result=await run(bound.clients,p,structuredClone(event),abort.signal,clock);abort.signal.throwIfAborted();return result;
  }catch{throw Error('scientific controller unconfirmed; reconcile before retry');}
  finally{if(timer)clearTimeout(timer);abort.abort();try{bound?.close();}catch{throw Error('scientific controller cleanup unconfirmed');}}
 };
}
