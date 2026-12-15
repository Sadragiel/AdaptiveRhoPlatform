import {DynamoDBClient} from '@aws-sdk/client-dynamodb';import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {SFNClient} from '@aws-sdk/client-sfn';import {SQSClient} from '@aws-sdk/client-sqs';
import {makeScientificDispatcherHostV2,type DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {observedDispatchPortsV2} from './scientific-observed-dispatch-v2.js';
import {readLaunchAdmissionV2,startScientificLaunchV2,type LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {parseControllerPinsV2} from './scientific-controller-host-v2.js';
import type {ObserverRequestV2} from './scientific-observer-handler-v2.js';

/** Concrete injectable clients allow the same dispatcher path to be exercised
 * with loopback DynamoDB and mocked external services. No default client here. */
export function launchingDispatchPortsV2(clients:Parameters<typeof observedDispatchPortsV2>[0],store:Parameters<typeof observedDispatchPortsV2>[1],
 p:DispatcherPinsV2,grant:LaunchAdmissionV2,now=()=>Math.floor(Date.now()/1000)){
 const base=observedDispatchPortsV2(clients,store,p.observer.observerPlan,p.observer.availableMicroUsd,now);
 let request:ObserverRequestV2|undefined;
 const ports:ReturnType<typeof observedDispatchPortsV2>={
  bind:async(...args)=>{await readLaunchAdmissionV2(clients.ddb,store,grant,args[4],now);return base.bind(...args);},
  start:async(r,signal)=>{request=structuredClone(r);return base.start(r,signal);},
  enqueue:async(queue,body,signal)=>{
   if(!request||request.body!==body)throw Error('missing launch dispatch binding');
   const sent=await base.enqueue(queue,body,signal);if(!sent.MessageId)throw Error('queue send unconfirmed');
   await startScientificLaunchV2(clients,store,request,grant,signal,now);return sent;
  }
 };return ports;
}

/** New opt-in dispatcher build. Published observation-only handler unchanged.
 * Callback token remains in protected workflow/queue transport, never logs/ledger.
 */
export function makeLaunchingDispatcherV2(pins:DispatcherPinsV2,launch:LaunchAdmissionV2,clock=()=>Math.floor(Date.now()/1000)){
 const grant=parseControllerPinsV2(JSON.stringify(launch));
 if(grant.campaignId!==pins.observer.campaignId||grant.configurationHash!==pins.observer.configurationHash||grant.controllerArn.split(':')[4]!==pins.observer.account)throw Error('launch dispatcher pin mismatch');
 return makeScientificDispatcherHostV2(pins,(p,now)=>{
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}};
  const raw=new DynamoDBClient(options),ddb=DynamoDBDocumentClient.from(raw),sfn=new SFNClient(options),sqs=new SQSClient(options);
  const store=new ScientificCampaignStoreV2(ddb,'adaptive-rho-dev-control-metadata',now);
  return {ports:launchingDispatchPortsV2({ddb,sfn,sqs},store,p,grant,now),close(){raw.destroy();sfn.destroy();sqs.destroy();}};
 },clock);
}
