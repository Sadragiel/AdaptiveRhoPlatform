import {GetCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {allocateValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {validatorGrantKeyV2} from './scientific-validator-grant-key-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {checkScientificCampaignTimingV2} from './scientific-smoke-timing-v2.js';
import {checkFinalizerWorkerWindowV2} from './scientific-finalizer-profile-v2.js';

/** Recompute both halves of the atomic funding record. Read-only: never
 * repairs a grant or converts a caller-supplied plan into funded authority. */
export async function loadObserverGrantV2(client:DynamoDBDocumentClient,
 store:Pick<ScientificCampaignStoreV2,'inspect'>,
 input:{campaignId:string;configurationHash:string;plan:ObserverBudgetV2;availableMicroUsd:number},
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 const host=structuredClone(input),table='adaptive-rho-dev-control-metadata';
 if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(host.campaignId)
  ||!/^sha256:[a-f0-9]{64}$/.test(host.configurationHash))throw Error('invalid observer grant scope');
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||now<0)throw Error('invalid observer grant clock');return now;};
 active();
 if(await client.config.region()!=='us-east-1'||await client.config.maxAttempts()!==1)throw Error('invalid observer grant SDK');
 const before=await store.inspect(host.campaignId);
 if(before.registration.configurationHash!==host.configurationHash||before.state.cancelled||active()>=before.state.deadline)
  throw Error('inactive observer grant campaign');
 checkScientificCampaignTimingV2(before.registration.envelope,host.campaignId,host.configurationHash);
 const allocation=allocateObserverBudgetV2(host.plan,host.availableMicroUsd,before.state.deadline);
 const grant=(await client.send(new GetCommand({TableName:table,
  Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${host.campaignId}`,sk:'OBSERVER_GRANT'},ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!grant||grant.version!=='14B.observer-grant.2'||grant.funded!==true||grant.cancelled!==false
  ||grant.configuration_hash!==host.configurationHash||grant.deadline!==before.state.deadline
  ||grant.plan_hash!==allocation.planHash||grant.reserved_micro_usd!==allocation.reservedMicroUsd
  ||grant.available_micro_usd!==host.availableMicroUsd||!Number.isSafeInteger(grant.remaining_services_micro_usd)
  ||grant.remaining_services_micro_usd<1)throw Error('invalid observer funding record');
 const validator=(await client.send(new GetCommand({TableName:table,Key:validatorGrantKeyV2(host.campaignId),ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!validator||validator.funded!==true||validator.cancelled!==false||validator.slots!==6
  ||validator.configuration_hash!==host.configurationHash||validator.deadline!==before.state.deadline
  ||!validator.plan||validator.plan.functionArn?.split(':')[4]!==host.plan.functionArn.split(':')[4]
  ||validator.plan.finalizer?.functionArn?.split(':')[4]!==host.plan.functionArn.split(':')[4])throw Error('invalid linked validator funding');
 checkFinalizerWorkerWindowV2(validator.plan.finalizer,before.registration.envelope);
 const validatorAllocation=allocateValidatorBudgetV2(validator.plan,before.registration.envelope.overheadMicroUsd,before.state.deadline);
 const validatorHash=contentHash(Buffer.from(JSON.stringify([host.campaignId,host.configurationHash,validatorAllocation.planHash])));
 if(validator.grant_hash!==validatorHash||grant.validator_grant_hash!==validatorHash
  ||host.availableMicroUsd+grant.remaining_services_micro_usd!==validator.plan.otherOverheadMicroUsd)
  throw Error('observer funding is not a disjoint overhead allocation');
 const after=await store.inspect(host.campaignId);
 // The trusted launch controller may reserve/attach the first worker while the
 // observer is reading its immutable grants. That is expected campaign progress,
 // not authority drift. Registration and deadline remain immutable; cancellation
 // or a backwards revision still fail closed.
 if(after.revision<before.revision||JSON.stringify(after.registration)!==JSON.stringify(before.registration)
  ||after.state.deadline!==before.state.deadline||after.state.cancelled||active()>=after.state.deadline)
  throw Error('observer grant campaign changed');
 return {allocation,validatorGrantHash:validatorHash,deadline:before.state.deadline};
}
