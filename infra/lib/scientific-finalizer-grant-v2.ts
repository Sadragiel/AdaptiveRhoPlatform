import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import type {ValidatorPinV2} from './scientific-validator-invocation-v2.js';
import {allocateValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {checkFinalizerWorkerWindowV2} from './scientific-finalizer-profile-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {validatorGrantKeyV2} from './scientific-validator-grant-key-v2.js';

/** Only trusted deployment pins and Lambda context select this lookup. Event
 * fields must never be used to choose campaign, validator or grant record. */
export async function loadFinalizerGrantV2(client:DynamoDBDocumentClient,table:string,
 store:Pick<ScientificCampaignStoreV2,'inspect'>,
 host:{campaignId:string;configurationHash:string;pin:ValidatorPinV2;scopeHash:string},
 invokedFunctionArn:string,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 host=structuredClone(host);
 const arn=/^arn:aws:lambda:us-east-1:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/;
 const owner=arn.exec(invokedFunctionArn)?.[1];
 if(!owner||arn.exec(host.pin.functionArn)?.[1]!==owner||invokedFunctionArn===host.pin.functionArn
   ||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(host.campaignId)
   ||[host.configurationHash,host.scopeHash,host.pin.codeHash].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h)))
  throw new Error('invalid finalizer grant host');
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||now<0)throw new Error('invalid grant clock');return now;};
 active();
 if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')throw new Error('invalid grant SDK');
 const before=await store.inspect(host.campaignId);
 const grant=(await client.send(new GetCommand({TableName:table,Key:validatorGrantKeyV2(host.campaignId),
  ConsistentRead:true}),{abortSignal:signal})).Item;
 const now=active();
 if(before.registration.campaignId!==host.campaignId||before.registration.configurationHash!==host.configurationHash
   ||before.state.cancelled||now>=before.state.deadline||!grant||grant.funded!==true||grant.cancelled!==false
   ||grant.slots!==6||grant.configuration_hash!==host.configurationHash||grant.deadline!==before.state.deadline
   ||grant.plan?.functionArn!==host.pin.functionArn||grant.plan?.codeHash!==host.pin.codeHash
   ||grant.plan?.scopeHash!==host.scopeHash||grant.plan?.finalizer?.functionArn!==invokedFunctionArn)
  throw new Error('inactive or mismatched finalizer grant');
 checkFinalizerWorkerWindowV2(grant.plan.finalizer,before.registration.envelope);
 const allocation=allocateValidatorBudgetV2(grant.plan,before.registration.envelope.overheadMicroUsd,before.state.deadline);
 const hash=contentHash(Buffer.from(JSON.stringify([host.campaignId,host.configurationHash,allocation.planHash])));
 if(grant.grant_hash!==hash||!grant.allocation||Object.entries(allocation).some(([k,v])=>grant.allocation[k]!==v))
  throw new Error('corrupted finalizer grant identity');
 const after=await store.inspect(host.campaignId);
 // Worker reservation/attachment is a legitimate concurrent state transition.
 // Finalizer authority is bound by the immutable registration and grant, not by
 // freezing the mutable campaign ledger during several consistent reads.
 if(active()>=after.state.deadline||after.state.cancelled||after.revision<before.revision
   ||after.state.deadline!==before.state.deadline
   ||JSON.stringify(after.registration)!==JSON.stringify(before.registration))
  throw new Error('grant campaign snapshot changed');
 // Recipient transaction still rechecks grant/cancellation before any side effect.
 return Object.freeze({...host,account:owner,functionArn:invokedFunctionArn,grantHash:hash});
}
