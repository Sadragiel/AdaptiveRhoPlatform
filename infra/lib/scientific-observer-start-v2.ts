import {TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {StartExecutionCommand,type SFNClient} from '@aws-sdk/client-sfn';
import {readObserverTimingV2} from './scientific-observer-timing-v2.js';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import type {ObserverRequestV2} from './scientific-observer-handler-v2.js';
import {loadObserverGrantV2} from './scientific-observer-grant-v2.js';
import {validatorGrantKeyV2} from './scientific-validator-grant-key-v2.js';
/** Trusted funded plan only. Durable intent BEFORE billable StartExecution.
 * No replay after uncertain response; no callback body persisted in ledger.
 * Funding OBSERVER_GRANT is intentionally a separate admission operation. */
export async function startScientificObserverV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient},
 store:Parameters<typeof readObserverTimingV2>[1],request:ObserverRequestV2,plan:ObserverBudgetV2,
 availableMicroUsd:number,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const r=structuredClone(request),p=structuredClone(plan);
 const timing=await readObserverTimingV2(clients.ddb,store,r.body,r.stage,r.executionArn,signal,clock);
 if(r.parentDeadline!==timing.parentDeadline||r.campaignDeadline!==timing.campaignDeadline)throw Error('observer deadline mismatch');
 const allocation=allocateObserverBudgetV2(p,availableMicroUsd,timing.campaignDeadline);
 if(p.workflowVersionArn.split(':')[4]!==r.executionArn.split(':')[4])throw Error('observer account mismatch');
 if(await clients.sfn.config.region()!=='us-east-1'||await clients.sfn.config.maxAttempts()!==1)throw Error('invalid observer start SDK');
 const funding=await loadObserverGrantV2(clients.ddb,store,{campaignId:timing.campaignId,
  configurationHash:timing.configurationHash,plan:p,availableMicroUsd},signal,clock);
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||now<timing.enteredAt||now-timing.enteredAt>30)throw Error('observer admission window expired');};
 const encoded=JSON.stringify(r);if(Buffer.byteLength(encoded)>200000)throw Error('observer input oversized');
 const inputHash=contentHash(Buffer.from(encoded)),name='obs-'+contentHash(Buffer.from(JSON.stringify([timing.campaignId,r.stage]))).slice(7);
 const snapshot=await store.inspect(timing.campaignId);
 if(snapshot.state.cancelled||snapshot.state.deadline!==timing.campaignDeadline||snapshot.registration.configurationHash!==timing.configurationHash)throw Error('observer campaign changed');
 const pk=`SCIENTIFIC_CAMPAIGN#${timing.campaignId}`;active();
 await clients.ddb.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:'adaptive-rho-dev-control-metadata',Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${timing.campaignId}`,sk:'OBSERVER_GRANT'},
   ConditionExpression:'plan_hash = :hash AND reserved_micro_usd = :amount AND funded = :yes AND cancelled = :no AND deadline = :deadline AND configuration_hash = :config AND validator_grant_hash = :validator',
   ExpressionAttributeValues:{':hash':allocation.planHash,':amount':allocation.reservedMicroUsd,':yes':true,':no':false,':deadline':timing.campaignDeadline,':config':timing.configurationHash,':validator':funding.validatorGrantHash}}},
  {ConditionCheck:{TableName:'adaptive-rho-dev-control-metadata',Key:{pk,sk:`OBSERVER_STAGE_TIMING#${r.stage}`},ConditionExpression:'digest = :digest',ExpressionAttributeValues:{':digest':contentHash(Buffer.from(JSON.stringify(timing)))}}},
  {Put:{TableName:'adaptive-rho-dev-control-metadata',Item:{pk,sk:`OBSERVER_START#${r.stage}`,input_hash:inputHash,plan_hash:allocation.planHash,name,outcome:'UNKNOWN'},ConditionExpression:'attribute_not_exists(pk)'}},
  {ConditionCheck:{TableName:'adaptive-rho-dev-control-metadata',Key:{pk,sk:'STATE'},ConditionExpression:'revision = :r AND digest = :d',ExpressionAttributeValues:{':r':snapshot.revision,':d':snapshot.digest}}},
  {ConditionCheck:{TableName:'adaptive-rho-dev-control-metadata',Key:validatorGrantKeyV2(timing.campaignId),
   ConditionExpression:'grant_hash = :hash AND funded = :yes AND cancelled = :no',
   ExpressionAttributeValues:{':hash':funding.validatorGrantHash,':yes':true,':no':false}}}
 ]}),{abortSignal:signal});active();
 const result=await clients.sfn.send(new StartExecutionCommand({stateMachineArn:p.workflowVersionArn,name,input:encoded}),{abortSignal:signal});
 const parts=p.workflowVersionArn.split(':'),expected=`arn:aws:states:us-east-1:${parts[4]}:execution:${parts[6]}:${name}`;
 if(result.executionArn!==expected)throw Error('observer start unconfirmed; reconcile intent');
 return {executionArn:expected,inputHash};
}
