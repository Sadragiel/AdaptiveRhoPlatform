import type {S3Client} from '@aws-sdk/client-s3';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {parseScientificBoundWorkV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';
import {ScientificInputS3V2} from './scientific-input-s3-v2.js';import {ScientificPublicationS3V2} from './scientific-publication-s3-v2.js';
import {bootstrapScientificWorkerV2,type ScientificHostV2} from './scientific-worker-bootstrap-v2.js';
import {pilotExecutionHandler} from './pilot-execution-handler.js';import type {PilotStageRuntime} from './pilot-stage-handler.js';
import {contentHash} from './cloud-worker-contract.js';import {encodePilotExecutionEnvelope,pilotExecutionShardObjectKey} from './pilot-execution-envelope.js';
import {scientificPilotWorkerTimeoutV2} from './scientific-pilot-timing-v2.js';
export interface PilotExecutionAssignment{campaign:string;attempt:string;configurationHash:string;dispatchHash:string;launchToken:string;deadline:number;bucket:string;shard:0|1}
export async function runPilotExecutionHost(store:ScientificCampaignStoreV2,s3:S3Client,a:PilotExecutionAssignment,host:ScientificHostV2,runtime:PilotStageRuntime,parent:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 parent.throwIfAborted();const now=clock();
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(a.deadline)||a.deadline<=now)throw Error('invalid pilot execution deadline');
 const active=await store.inspect(a.campaign),binding=active.registration.envelope.pilotTiming;
 const maximumSeconds=scientificPilotWorkerTimeoutV2(binding,a.campaign,a.configurationHash,'execution');
 if(active.state.cancelled||active.registration.configurationHash!==a.configurationHash||
  a.deadline>active.state.deadline||a.deadline-now>maximumSeconds)throw Error('invalid pilot execution deadline');
 parent.throwIfAborted();
 const signal=AbortSignal.any([parent,AbortSignal.timeout((a.deadline-now)*1000)]),body=await store.workerBody(a.campaign,a.attempt),work=parseScientificBoundWorkV2(body,'execution');
 const intent=await store.inspectLaunch(a.campaign,a.attempt);if(work.experiment_id!==a.campaign||work.configuration_hash!==a.configurationHash||intent.launchToken!==a.launchToken||intent.dispatchDigest!==a.dispatchHash||intent.dispatch.deadline!==a.deadline||intent.dispatch.image_digest!==host.image_digest||intent.dispatch.code_revision!==host.code_revision||intent.owner.stage!=='execution')throw Error('pilot execution assignment differs from launch binding');
 const scopedObjects=binding?.version==='14B.pilot-timing.3';
 const input=new ScientificInputS3V2(s3,a.bucket,body,'execution',intent.dispatch,signal),
  output=new ScientificPublicationS3V2(s3,a.bucket,body,'execution',scopedObjects?a.shard:undefined),
  handler=pilotExecutionHandler(runtime,a.shard,binding);
 return bootstrapScientificWorkerV2(store,body,'execution',a.attempt,host,input.read.bind(input),signal,async(workspace,current,configuration)=>{
  const result=await handler(workspace,current,configuration),attached=(await store.inspect(a.campaign)).state.attempts.find(x=>x.id===a.attempt);
  if(!attached?.taskArn||attached.stage!=='execution'||attached.stopped)throw Error('pilot execution attachment absent');
  const identity={campaign:a.campaign,configurationHash:a.configurationHash,attempt:a.attempt,taskArn:attached.taskArn,shard:a.shard};
  const refs=[], versions=new Map<string,string>();
  for(const file of result.files){
   const bytes=await import('node:fs/promises').then(fs=>fs.readFile(`${result.directory}/${file.path}`));
   if(bytes.length!==file.bytes||contentHash(bytes)!==file.sha256)throw Error('pilot execution output changed');
   const key=scopedObjects?pilotExecutionShardObjectKey(identity,file.sha256)
    :`${scientificWorkKeyV2(a.campaign,a.configurationHash,'execution')}/objects/${file.sha256.slice(7)}`;
   let version_id=versions.get(key);
   if(version_id===undefined){
    version_id=await output.putIfAbsent(key,bytes,current);
    const actual=await output.read(key,version_id,current);
    if(actual.length!==bytes.length||contentHash(actual)!==file.sha256)throw Error('pilot output readback mismatch');
    versions.set(key,version_id);
   }
   refs.push({path:file.path,key,version_id,sha256:file.sha256,bytes:file.bytes});
  }
  const envelope=encodePilotExecutionEnvelope(identity,result.receipt.profile_hash,intent.dispatch.settings.sha256,refs,scopedObjects);
  const sha256=contentHash(envelope),key=`${scientificWorkKeyV2(a.campaign,a.configurationHash,'execution')}/objects/${sha256.slice(7)}`,version_id=await output.putIfAbsent(key,envelope,current),actual=await output.read(key,version_id,current);if(actual.length!==envelope.length||contentHash(actual)!==sha256)throw Error('pilot execution envelope readback mismatch');
  await store.recordExecutionReport(body,a.attempt,attached.taskArn,{key,version_id,sha256,bytes:envelope.length});return {key,version_id,sha256,bytes:envelope.length};
 },clock);
}
