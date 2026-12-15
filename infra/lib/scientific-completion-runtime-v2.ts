import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {ECSClient} from '@aws-sdk/client-ecs';
import {S3Client} from '@aws-sdk/client-s3';
import {SFNClient} from '@aws-sdk/client-sfn';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {scientificCompletionEcsV2} from './scientific-completion-ecs-v2.js';
import {scientificCompletionS3V2,readScientificCompletionManifestVersionV2} from './scientific-completion-s3-v2.js';
import {pilotExecutionAggregateReadyKeyV2,readPilotExecutionAggregateReadyV2} from './scientific-pilot-aggregate-ready-v2.js';
import {handoffScientificCompletionV2} from './scientific-completion-handoff-v2.js';
import {startFinalizerCompanionV2} from './scientific-companion-start-v2.js';
import type {ScientificStageV2} from './scientific-work-contract-v2.js';
import {scientificCompletionPinsV2} from './scientific-completion-pins-v2.js';

export interface CompletionRuntimeConfigV2 {
 account:string;campaignId:string;configurationHash:string;executionArn:string;
 parentDeadline:number;campaignDeadline:number;grantHash:string;
 finalizerArn:string;companionVersionArn:string;
}
/** Concrete SDK composition. Config belongs to trusted controller, not worker
 * input. No calls at construction; one observation per handoff, no polling loop.
 * External host must enforce bounded invocation count and protect callback input.
 */
export function createScientificCompletionRuntimeV2(input:CompletionRuntimeConfigV2,clock=()=>Math.floor(Date.now()/1000)){
 const c=structuredClone(input);
 scientificCompletionPinsV2(c.account,{finalizerArn:c.finalizerArn,companionVersionArn:c.companionVersionArn});
 if(!/^[0-9]{12}$/.test(c.account)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(c.campaignId)
  ||![c.configurationHash,c.grantHash].every(h=>/^sha256:[a-f0-9]{64}$/.test(h))
  ||!c.executionArn.startsWith(`arn:aws:states:us-east-1:${c.account}:execution:`)
  ||![c.parentDeadline,c.campaignDeadline].every(n=>Number.isSafeInteger(n)&&n>clock()))throw Error('invalid trusted completion configuration');
 const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}};
 const dynamo=new DynamoDBClient(options),doc=DynamoDBDocumentClient.from(dynamo),ecs=new ECSClient(options),s3=new S3Client(options),sfn=new SFNClient(options);
 const store=new ScientificCampaignStoreV2(doc,'adaptive-rho-dev-control-metadata');let closed=false;
 const scope={campaignId:c.campaignId,configurationHash:c.configurationHash,functionArn:c.finalizerArn};
 const ports={observe:scientificCompletionEcsV2(ecs,c.account),manifest:scientificCompletionS3V2(s3,c),
  pilotExecutionManifest:async(key:string,signal:AbortSignal)=>{
   signal.throwIfAborted();
   const row=(await doc.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',
    Key:pilotExecutionAggregateReadyKeyV2(c.campaignId),ConsistentRead:true}),{abortSignal:signal})).Item;
   signal.throwIfAborted();
   if(!row)return null;
   const receipt=readPilotExecutionAggregateReadyV2(row,c.campaignId,c.configurationHash);
   if(receipt.key!==key)throw Error('pilot aggregate manifest scope mismatch');
   return readScientificCompletionManifestVersionV2(s3,c,receipt,signal);
  },
  start:(payload:Uint8Array,signal:AbortSignal)=>startFinalizerCompanionV2({ddb:doc,sfn},scope,c.companionVersionArn,payload,c.grantHash,signal,clock)};
 return {async handoff(body:string,stage:ScientificStageV2,signal:AbortSignal){if(closed)throw Error('completion runtime closed');return handoffScientificCompletionV2(c,body,stage,store,ports,signal,clock);},
  close(){closed=true;dynamo.destroy();ecs.destroy();s3.destroy();sfn.destroy();}};
}
