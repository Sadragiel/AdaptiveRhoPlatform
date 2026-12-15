import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {parseScientificWorkV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {checkScientificCampaignTimingV2,scientificSmokeTimingV2} from './scientific-smoke-timing-v2.js';
import {contentHash} from './cloud-worker-contract.js';
const table='adaptive-rho-dev-control-metadata',version='14B.observer-stage-timing.1';
interface Timing {campaignId:string;configurationHash:string;executionArn:string;stage:ScientificStageV2;bodyHash:string;enteredAt:number;parentDeadline:number;campaignDeadline:number;}
type Store=Pick<ScientificCampaignStoreV2,'inspect'|'inspectWorkflow'>;
async function ready(client:DynamoDBDocumentClient,signal:AbortSignal){signal.throwIfAborted();if(await client.config.region()!=='us-east-1'||await client.config.maxAttempts()!==1)throw Error('invalid timing SDK');}
function parent(arn:string){if(!/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}$/.test(arn))throw Error('invalid timing parent');}
const timingKey=(id:string,stage:ScientificStageV2)=>({pk:`SCIENTIFIC_CAMPAIGN#${id}`,sk:`OBSERVER_STAGE_TIMING#${stage}`});
/** One immutable registration BEFORE work dispatch. enteredAt must be AWS-owned
 * parent State.EnteredTime converted by trusted dispatcher, never wall-clock
 * time substituted by a redelivered message. No overwrite or uncertain retry.
 */
export async function bindObserverTimingV2(client:DynamoDBDocumentClient,store:Store,body:string,stage:ScientificStageV2,
 executionArn:string,enteredAt:number,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 await ready(client,signal);parent(executionArn);const w=parseScientificWorkV2(body,stage),now=clock();
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(enteredAt)||enteredAt<1||enteredAt>now||now-enteredAt>30)throw Error('untrusted or stale stage entry');
 await store.inspectWorkflow(w.experiment_id,w.configuration_hash,executionArn);
 const snap=await store.inspect(w.experiment_id);
 const {pilot}=checkScientificCampaignTimingV2(snap.registration.envelope,w.experiment_id,w.configuration_hash);
 const stageSeconds=stage==='execution'&&pilot?pilot.executionParentSeconds:scientificSmokeTimingV2.parentSeconds;
 if(snap.registration.configurationHash!==w.configuration_hash||snap.state.cancelled||snap.state.deadline<=now
  ||snap.state.attempts.some(a=>a.stage===stage))throw Error('timing must precede active stage work');
 const data:Timing={campaignId:w.experiment_id,configurationHash:w.configuration_hash,executionArn,stage,
  bodyHash:contentHash(Buffer.from(body)),enteredAt,parentDeadline:enteredAt+stageSeconds,campaignDeadline:snap.state.deadline};
 if(data.campaignDeadline<data.parentDeadline)throw Error('campaign cannot contain stage');
 const canonical=JSON.stringify(data),digest=contentHash(Buffer.from(canonical));
 const binding=JSON.stringify({campaignId:data.campaignId,configurationHash:data.configurationHash,executionArn});
 signal.throwIfAborted();await client.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:table,Key:{pk:timingKey(data.campaignId,stage).pk,sk:'STATE'},ConditionExpression:'revision = :r AND digest = :d',ExpressionAttributeValues:{':r':snap.revision,':d':snap.digest}}},
  {ConditionCheck:{TableName:table,Key:{pk:timingKey(data.campaignId,stage).pk,sk:'WORKFLOW'},ConditionExpression:'#v = :v AND canonical = :c',ExpressionAttributeNames:{'#v':'version'},ExpressionAttributeValues:{':v':'14B.scientific-workflow.2',':c':binding}}},
  {Put:{TableName:table,Item:{...timingKey(data.campaignId,stage),version,canonical,digest},ConditionExpression:'attribute_not_exists(pk)'}}
 ]}),{abortSignal:signal});return Object.freeze(data);
}
export async function readObserverTimingV2(client:DynamoDBDocumentClient,store:Store,body:string,stage:ScientificStageV2,
 executionArn:string,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 await ready(client,signal);parent(executionArn);const w=parseScientificWorkV2(body,stage);
 const row=(await client.send(new GetCommand({TableName:table,Key:timingKey(w.experiment_id,stage),ConsistentRead:true}),{abortSignal:signal})).Item;
 if(!row||row.version!==version||typeof row.canonical!=='string'||row.canonical.length>4096||contentHash(Buffer.from(row.canonical))!==row.digest)throw Error('timing missing or corrupt');
 const d=JSON.parse(row.canonical) as Timing;
 if(Object.keys(d).length!==8||d.campaignId!==w.experiment_id||d.configurationHash!==w.configuration_hash||d.executionArn!==executionArn
  ||d.stage!==stage||d.bodyHash!==contentHash(Buffer.from(body))||!Number.isSafeInteger(d.enteredAt)||d.enteredAt<1
  ||!Number.isSafeInteger(d.parentDeadline)||d.parentDeadline<=d.enteredAt||!Number.isSafeInteger(d.campaignDeadline)||d.campaignDeadline<d.parentDeadline)throw Error('timing binding mismatch');
 const now=clock();if(!Number.isSafeInteger(now)||now<d.enteredAt||now>=d.parentDeadline)throw Error('timing expired');
 await store.inspectWorkflow(d.campaignId,d.configurationHash,executionArn);const snap=await store.inspect(d.campaignId);
 if(snap.state.cancelled||snap.state.deadline!==d.campaignDeadline||snap.registration.configurationHash!==d.configurationHash)throw Error('timing campaign changed');
 const {pilot}=checkScientificCampaignTimingV2(snap.registration.envelope,d.campaignId,d.configurationHash);
 const stageSeconds=stage==='execution'&&pilot?pilot.executionParentSeconds:scientificSmokeTimingV2.parentSeconds;
 if(d.parentDeadline!==d.enteredAt+stageSeconds)throw Error('timing binding mismatch');
 signal.throwIfAborted();return Object.freeze(d);
}
