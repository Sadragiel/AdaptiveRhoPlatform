import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {loadFinalizerGrantV2} from './scientific-finalizer-grant-v2.js';
import {readObserverTimingV2} from './scientific-observer-timing-v2.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
import type {ObserverRequestV2} from './scientific-observer-handler-v2.js';
import type {ValidatorPinV2} from './scientific-validator-invocation-v2.js';
import {scientificCompletionPinsV2,type ScientificCompletionPinsV2} from './scientific-completion-pins-v2.js';

/** Deployment-owned scope, independently persisted timing and funded grant.
 * This checks finalization funding only; observer polling allocation is still a
 * separate gate before admitting any observer workflow. */
export function createObserverResolverV2(client:DynamoDBDocumentClient,
 store:Pick<ScientificCampaignStoreV2,'inspect'|'inspectWorkflow'>,
 input:{account:string;campaignId:string;configurationHash:string;pin:ValidatorPinV2;scopeHash:string;completion?:ScientificCompletionPinsV2},
 clock=()=>Math.floor(Date.now()/1000)){
 const host=structuredClone(input);
 if(!/^[0-9]{12}$/.test(host.account))throw Error('invalid resolver owner');
 const completion=scientificCompletionPinsV2(host.account,host.completion);
 return async(request:ObserverRequestV2,signal:AbortSignal)=>{
  const work=parseScientificWorkV2(request.body,request.stage);
  if(work.experiment_id!==host.campaignId||work.configuration_hash!==host.configurationHash
   ||!request.executionArn.startsWith(`arn:aws:states:us-east-1:${host.account}:execution:`))throw Error('resolver scope mismatch');
  const timing=await readObserverTimingV2(client,store,request.body,request.stage,request.executionArn,signal,clock);
  if(request.parentDeadline!==timing.parentDeadline||request.campaignDeadline!==timing.campaignDeadline)throw Error('caller cannot choose deadline');
  const {finalizerArn}=completion;
  const grant=await loadFinalizerGrantV2(client,'adaptive-rho-dev-control-metadata',store,host,finalizerArn,signal,clock);
  const after=await readObserverTimingV2(client,store,request.body,request.stage,request.executionArn,signal,clock);
  if(JSON.stringify(after)!==JSON.stringify(timing))throw Error('timing changed during grant lookup');
  return {account:host.account,campaignId:host.campaignId,configurationHash:host.configurationHash,
   executionArn:timing.executionArn,parentDeadline:timing.parentDeadline,campaignDeadline:timing.campaignDeadline,
   grantHash:grant.grantHash,...completion};
 };
}
