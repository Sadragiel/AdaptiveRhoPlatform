import {GetObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {ECSClient} from '@aws-sdk/client-ecs';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {readObserverTimingV2} from './scientific-observer-timing-v2.js';
import {readLaunchAdmissionV2,type LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {parseLaunchPlanV2,launchAttemptIdentityV2} from './scientific-launch-plan-v2.js';
import {assertScientificPilotTimingMatchV2,scientificPilotDispatchDeadlineV2} from './scientific-pilot-timing-v2.js';
import {runScientificStageRuntimeV2} from './scientific-stage-runtime-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {collectScientificExecutionV2} from './scientific-execution-collector-v2.js';
import {scientificCompletionEcsV2} from './scientific-completion-ecs-v2.js';
import {ScientificPublicationS3V2} from './scientific-publication-s3-v2.js';
import {ScientificInputS3V2} from './scientific-input-s3-v2.js';
import {publishScientificResultV2} from './scientific-result-publisher-v2.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
import {executionCandidateFilesV2} from './scientific-execution-candidate-v2.js';
import {collectPilotExecution} from './pilot-execution-collector.js';
import {pilotExecutionCandidateFiles} from './pilot-execution-candidate.js';
import {pilotExecutionAggregateReadyKeyV2,pilotExecutionAggregateReadyV2} from './scientific-pilot-aggregate-ready-v2.js';
const table='adaptive-rho-dev-control-metadata';
export async function scientificControllerRuntimeV2(clients:{ddb:DynamoDBDocumentClient;s3:S3Client;ecs:ECSClient},
 grant:LaunchAdmissionV2,event:any,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 signal.throwIfAborted();
 if(!event||Object.keys(event).sort().join(',')!=='index,launchExecutionArn,operation,request'||!['launch','collect'].includes(event.operation)||!Number.isInteger(event.index))throw Error('invalid controller event');
 const r=event.request;
 if(!r||Object.keys(r).sort().join(',')!=='body,campaignDeadline,executionArn,parentDeadline,stage')throw Error('invalid launch request');
 const work=parseScientificWorkV2(r.body,r.stage),account=grant.controllerArn.split(':')[4],store=new ScientificCampaignStoreV2(clients.ddb,table,clock);
 if(work.experiment_id!==grant.campaignId||work.configuration_hash!==grant.configurationHash||
  (event.operation==='collect'?(r.stage!=='execution'||event.index<0||event.index>=48):(event.index<0||event.index>=(r.stage==='execution'?2:1))))throw Error('controller slot mismatch');
 const funded=await readLaunchAdmissionV2(clients.ddb,store,grant,signal,clock);
 const timing=await readObserverTimingV2(clients.ddb,store,r.body,r.stage,r.executionArn,signal,clock);
 if(timing.parentDeadline!==r.parentDeadline||timing.campaignDeadline!==r.campaignDeadline||clock()>r.parentDeadline-270)throw Error('controller timing mismatch');
 const pk=`SCIENTIFIC_CAMPAIGN#${grant.campaignId}`,startKey={pk,sk:`LAUNCH_WORKFLOW#${r.stage}`};
 const start=(await clients.ddb.send(new GetCommand({TableName:table,Key:startKey,ConsistentRead:true}),{abortSignal:signal})).Item;
 const inputHash=contentHash(Buffer.from(JSON.stringify(r)));
 if(!start||start.input_hash!==inputHash||start.grant_hash!==funded.allocation.digest||event.launchExecutionArn!==`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-launch:${start.name}`)throw Error('unbound controller execution');
 const claim=async(sk:string,receipt?:ReturnType<typeof pilotExecutionAggregateReadyV2>)=>clients.ddb.send(new TransactWriteCommand({TransactItems:[
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_LAUNCH_GRANT#${grant.campaignId}`,sk:'LAUNCH_GRANT'},ConditionExpression:'digest = :d AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':d':funded.allocation.digest,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_OBSERVER_GRANT#${grant.campaignId}`,sk:'OBSERVER_GRANT'},ConditionExpression:'plan_hash = :h AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':funded.observerHash,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:{pk:`SCIENTIFIC_VALIDATOR_GRANT#${grant.campaignId}`,sk:'VALIDATOR_GRANT'},ConditionExpression:'grant_hash = :h AND funded = :yes AND cancelled = :no',ExpressionAttributeValues:{':h':funded.validatorHash,':yes':true,':no':false}}},
  {ConditionCheck:{TableName:table,Key:startKey,ConditionExpression:'input_hash = :i AND grant_hash = :g',ExpressionAttributeValues:{':i':inputHash,':g':funded.allocation.digest}}},
  {Put:{TableName:table,Item:{pk,sk,input_hash:inputHash,grant_hash:funded.allocation.digest,...receipt},ConditionExpression:'attribute_not_exists(pk)'}}
 ]}),{abortSignal:signal});
 await claim(`CONTROLLER_CALL#${r.stage}#${event.operation}#${event.index}`);
 if(await clients.s3.config.region()!=='us-east-1'||await clients.s3.config.maxAttempts()!==1)throw Error('invalid plan SDK');
 const bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`;
 const response=await clients.s3.send(new GetObjectCommand({Bucket:bucket,Key:grant.plan.key,VersionId:grant.plan.version}),{abortSignal:signal});
 if(response.VersionId!==grant.plan.version||response.ContentLength!==grant.plan.bytes||!response.Body)throw Error('launch plan response mismatch');
 const chunks:Buffer[]=[];let size=0;try{for await(const chunk of response.Body as AsyncIterable<Uint8Array>){signal.throwIfAborted();size+=chunk.length;if(size>grant.plan.bytes)throw Error('launch plan overflow');chunks.push(Buffer.from(chunk));}}finally{(response.Body as any).destroy?.();}
 const bytes=Buffer.concat(chunks);if(size!==grant.plan.bytes||contentHash(bytes)!==grant.plan.sha256)throw Error('launch plan integrity mismatch');
 const plan=parseLaunchPlanV2(bytes);
 if(plan.account!==account||plan.campaignId!==grant.campaignId||plan.configurationHash!==grant.configurationHash)throw Error('foreign launch plan');
 for(const [stage,s]of Object.entries(plan.stages)){const approved=funded.snapshot.registration.envelope.stages[stage as keyof typeof plan.stages];if(s.imageDigest!==approved.imageDigest||s.workerSeconds>approved.taskDeadlineSeconds)throw Error('launch plan differs from campaign envelope');}
 assertScientificPilotTimingMatchV2(plan.pilotTiming,funded.snapshot.registration.envelope.pilotTiming,grant.campaignId,grant.configurationHash);
 const stage=plan.stages[work.task_class];
 if(event.operation==='launch'){
  const identity=launchAttemptIdentityV2(plan,work.task_class,event.index);
  const deadline=plan.pilotTiming&&work.task_class==='execution'
   ?scientificPilotDispatchDeadlineV2(plan.pilotTiming,plan.campaignId,plan.configurationHash,event.index,
      timing.enteredAt,clock(),timing.parentDeadline)
   :timing.enteredAt+stage.workerSeconds;
  await runScientificStageRuntimeV2(clients,r.body,{campaignId:grant.campaignId,configurationHash:grant.configurationHash,stage:work.task_class,...identity,executionArn:r.executionArn,
   ...(plan.pilotTiming?{requirePilotEntrypoint:true as const}:{}),
   dispatch:{version:'14B.scientific-dispatch.2',cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,task_definition:stage.taskDefinition,image_digest:stage.imageDigest,code_revision:stage.codeRevision,
    deadline,settings:stage.settings[event.index]}},plan.network,signal,clock);
  return {status:'LAUNCHED'};
 }
 const snapshot=await store.inspect(grant.campaignId),owners=snapshot.state.attempts.filter(a=>a.stage==='execution');
 if(owners.length!==2)throw Error('collector membership mismatch');
 if(owners.some(a=>!a.taskArn||!a.stopped))return {status:'PENDING'};
 const publication=new ScientificPublicationS3V2(clients.s3,bucket,r.body,'execution',plan.pilotTiming?.version==='14B.pilot-timing.3'?'collector':undefined);
 const readers:{binding:Awaited<ReturnType<ScientificCampaignStoreV2['inspectDispatch']>>;reader:ScientificInputS3V2}[]=[];for(const owner of owners){const binding=await store.inspectDispatch(r.body,'execution',owner.id);readers.push({binding,reader:new ScientificInputS3V2(clients.s3,bucket,r.body,'execution',binding.dispatch,signal)});}
 const read=async(key:string,version:string,abort:AbortSignal)=>{
  const bound=readers.find(x=>x.binding.dispatch.settings.key===key&&x.binding.dispatch.settings.version_id===version);
  return bound?bound.reader.read(key,version,abort):publication.read(key,version,abort);
 };
 const observe=scientificCompletionEcsV2(clients.ecs,account);
 const first=readers[0],firstSettings=JSON.parse(Buffer.from(await first.reader.read(first.binding.dispatch.settings.key,first.binding.dispatch.settings.version_id,signal)).toString('utf8'));
 const observation={read,observe:async(arn:string,abort:AbortSignal)=>{const o=await observe(arn,abort);if(o.exitCode===undefined)throw Error('collector requires STOPPED');return {...o,exitCode:o.exitCode};}};
 const pilot=plan.pilotTiming?.version==='14B.pilot-timing.3';
 const files=firstSettings.schema_version==='pilot-execution-dispatch.1'
  ? pilotExecutionCandidateFiles(grant.campaignId,grant.configurationHash,await collectPilotExecution(store,r.body,observation,signal,clock))
  : executionCandidateFilesV2(grant.campaignId,grant.configurationHash,await collectScientificExecutionV2(store,r.body,observation,signal,clock));
 await claim('AGGREGATE_PUBLICATION#execution');
 const artifact=await publishScientificResultV2(r.body,'execution',stage.imageDigest,files,{read:(k,v,s)=>publication.read(k,v,s),putIfAbsent:(k,b,s)=>publication.putIfAbsent(k,b,s),guard:async()=>{
  const current=await store.inspect(grant.campaignId);if(current.digest!==snapshot.digest||current.state.cancelled||clock()>r.parentDeadline-270)throw Error('aggregate snapshot changed');
 }},signal,pilot?'pilot-execution-aggregate':'serial');
 if(pilot){
  signal.throwIfAborted();
  await claim(pilotExecutionAggregateReadyKeyV2(grant.campaignId).sk,pilotExecutionAggregateReadyV2(artifact,grant.campaignId,grant.configurationHash));
 }
 return {status:'PUBLISHED'}; // Not mathematically accepted; observer/finalizer owns that.
}
