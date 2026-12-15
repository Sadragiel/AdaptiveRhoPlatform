import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { contentHash } from './cloud-worker-contract.js';
import { scientificStagesV2, type ScientificStageV2 } from './scientific-work-contract-v2.js';
import { parseFinalizerRequestV2 } from './scientific-finalizer-request-v2.js';
import { validatorGrantKeyV2 } from './scientific-validator-grant-key-v2.js';

export interface FinalizerDispatchRequestV2 {
 campaignId:string;configurationHash:string;stage:ScientificStageV2;mode:'initial'|'resume';
 grantHash:string;functionArn:string;payload:Uint8Array;deadline:number;
}

/** Pure reservation shared with the direct-workflow adapter. Contains no token:
 * only hash of exact canonical payload bytes. Never accept a transaction from
 * untrusted workflow input in place of building this validated scope. */
export function finalizerReservationV2(table:string,request:FinalizerDispatchRequestV2,now:number) {
 const r={...request,payload:Buffer.from(request.payload)};
 if(!/^[A-Za-z0-9_.-]{3,255}$/.test(table)||!Number.isSafeInteger(now)||now<0||now>=r.deadline)
  throw new Error('invalid reservation table or time');
 if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(r.campaignId)||!scientificStagesV2.includes(r.stage)
    ||!['initial','resume'].includes(r.mode)||[r.configurationHash,r.grantHash].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))
    ||!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(r.functionArn)
    ||!Number.isSafeInteger(r.deadline)||!r.payload.length||r.payload.length>65536)
    throw new Error('invalid finalizer dispatch');
 const body=parseFinalizerRequestV2(r.payload);
 if(body.stage!==r.stage||body.mode!==r.mode||body.deadline!==r.deadline
    ||body.proposed.experiment_id!==r.campaignId||body.proposed.configuration_hash!==r.configurationHash)
    throw new Error('finalizer payload dispatch mismatch');
 const pk=`SCIENTIFIC_CAMPAIGN#${r.campaignId}`;
 const items:any[]=[{ConditionCheck:{TableName:table,Key:validatorGrantKeyV2(r.campaignId),
    ConditionExpression:'grant_hash = :grant AND configuration_hash = :config AND funded = :yes AND cancelled = :no AND deadline >= :deadline AND #plan.finalizer.maxInvocations = :slots AND #plan.finalizer.functionArn = :function',
    ExpressionAttributeNames:{'#plan':'plan'},ExpressionAttributeValues:{':grant':r.grantHash,':config':r.configurationHash,
      ':yes':true,':no':false,':deadline':r.deadline,':slots':12,':function':r.functionArn}}}];
 if(r.mode==='resume')items.push({ConditionCheck:{TableName:table,Key:{pk,sk:`FINALIZER_DISPATCH#${r.stage}#initial`},
    ConditionExpression:'grant_hash = :grant',ExpressionAttributeValues:{':grant':r.grantHash}}});
 items.push({Put:{TableName:table,Item:{pk,sk:`FINALIZER_DISPATCH#${r.stage}#${r.mode}`,grant_hash:r.grantHash,
    payload_hash:contentHash(r.payload),function_arn:r.functionArn,deadline:r.deadline,outcome:'UNKNOWN'},
    ConditionExpression:'attribute_not_exists(pk)'}});
 return {TransactItems:items};
}

/** Runs in caller BEFORE invoking finalizer, not inside a billable duplicate
 * finalizer invocation. Only six initial + six resume slots; uncertain claims
 * never replay. IAM/trigger design must prevent bypassing this caller. */
export async function dispatchFinalizerV2(client:DynamoDBDocumentClient,table:string,
  request:FinalizerDispatchRequestV2,
  invoke:(arn:string,payload:Uint8Array,signal:AbortSignal)=>Promise<void>,signal:AbortSignal,
  clock=()=>Math.floor(Date.now()/1000)) {
  const r={...request,payload:Buffer.from(request.payload)};
  const active=()=>{signal.throwIfAborted();const now=clock();
    if(!Number.isSafeInteger(now)||now<0||now>=r.deadline)throw new Error('finalizer dispatch expired');};
  const reservation=finalizerReservationV2(table,r,clock());
  active();if(await client.config.maxAttempts()!==1)throw new Error('dispatch retries prohibited');
  await client.send(new TransactWriteCommand(reservation),{abortSignal:signal});
  active();await invoke(r.functionArn,r.payload,signal);
}
