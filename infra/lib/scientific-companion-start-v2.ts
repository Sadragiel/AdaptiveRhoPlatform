import {TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {StartExecutionCommand,type SFNClient} from '@aws-sdk/client-sfn';
import {prepareFinalizerCompanionInputV2,type FinalizerCompanionScopeV2} from './scientific-finalizer-companion-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {validatorGrantKeyV2} from './scientific-validator-grant-key-v2.js';

/** Single-use durable start BEFORE billable companion execution. No uncertain
 * retry/recovery resend; returns only ARN, never token-bearing input. Trusted
 * host must fence completion/parent binding before calling. Not a queue trigger.
 */
export async function startFinalizerCompanionV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient},
 scope:FinalizerCompanionScopeV2,stateMachineVersionArn:string,payload:Uint8Array,grantHash:string,
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 const s={...scope},input=prepareFinalizerCompanionInputV2(s,payload,grantHash);
 const m=/^arn:aws:states:us-east-1:([0-9]{12}):stateMachine:([A-Za-z0-9_-]{1,80}):([1-9][0-9]*)$/.exec(stateMachineVersionArn);
 if(!m||s.functionArn.split(':')[4]!==m[1])throw Error('immutable companion workflow version required');
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||now<0||now>=input.deadline)throw Error('companion start expired');};
 active();for(const client of [clients.ddb,clients.sfn])if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')throw Error('invalid companion SDK');
 const encoded=JSON.stringify(input);if(Buffer.byteLength(encoded)>200000)throw Error('companion input too large');
 const inputHash=contentHash(Buffer.from(encoded)),name='fin-'+contentHash(Buffer.from(JSON.stringify([s.campaignId,input.stage,input.mode]))).slice(7);
 const expectedArn=`arn:aws:states:us-east-1:${m[1]}:execution:${m[2]}:${name}`;
 await clients.ddb.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:'adaptive-rho-dev-control-metadata',Key:validatorGrantKeyV2(s.campaignId),
   ConditionExpression:'grant_hash = :grant AND configuration_hash = :config AND funded = :yes AND cancelled = :no AND deadline >= :deadline AND #plan.finalizer.functionArn = :function',
   ExpressionAttributeNames:{'#plan':'plan'},ExpressionAttributeValues:{':grant':grantHash,':config':s.configurationHash,':yes':true,':no':false,':deadline':input.deadline,':function':s.functionArn}}},
  {Put:{TableName:'adaptive-rho-dev-control-metadata',Item:{pk:`SCIENTIFIC_CAMPAIGN#${s.campaignId}`,sk:`FINALIZER_COMPANION_START#${input.stage}#${input.mode}`,
   grant_hash:grantHash,input_hash:inputHash,state_machine_arn:stateMachineVersionArn,execution_name:name,outcome:'UNKNOWN'},ConditionExpression:'attribute_not_exists(pk)'}}
 ]}),{abortSignal:signal});
 active();const result=await clients.sfn.send(new StartExecutionCommand({stateMachineArn:stateMachineVersionArn,name,input:encoded}),{abortSignal:signal});
 active();if(result.executionArn!==expectedArn)throw Error('companion start unconfirmed; reconcile intent');
 return {executionArn:expectedArn,inputHash};
}
