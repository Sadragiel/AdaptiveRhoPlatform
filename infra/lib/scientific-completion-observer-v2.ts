import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {parseScientificWorkV2,scientificWorkKeyV2,type ScientificStageV2,type StageArtifactV2} from './scientific-work-contract-v2.js';
import {parseStageManifestV2} from './scientific-stage-inputs-v2.js';
import {contentHash} from './cloud-worker-contract.js';

/** One bounded read-only observation; not a polling loop, acceptance or launcher.
 * Caller retains the original controller message/token, never a worker view.
 * Execution aggregate must already have been published by the trusted collector.
 */
export async function observeScientificCompletionV2(store:Pick<ScientificCampaignStoreV2,'inspect'|'inspectWorkflow'>,
 body:string,stage:ScientificStageV2,executionArn:string,
 ports:{observe(arn:string,signal:AbortSignal):Promise<{taskArn:string;lastStatus:string;exitCode?:number}>;
  manifest(key:string,signal:AbortSignal):Promise<{version:string;bytes:Uint8Array}|null>},
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)):
 Promise<{status:'PENDING'}|{status:'READY';artifact:StageArtifactV2;revision:number;digest:string}> {
 signal.throwIfAborted();const w=parseScientificWorkV2(body,stage);
 await store.inspectWorkflow(w.experiment_id,w.configuration_hash,executionArn);
 const before=await store.inspect(w.experiment_id);
 const active=(s:typeof before)=>{signal.throwIfAborted();const now=clock();
  if(!Number.isSafeInteger(now)||now<0||now>=s.state.deadline||s.state.cancelled
   ||s.registration.campaignId!==w.experiment_id||s.registration.configurationHash!==w.configuration_hash)
   throw Error('completion campaign inactive');};
 active(before);const owners=before.state.attempts.filter(a=>a.stage===stage),expected=stage==='execution'?2:1;
 if(owners.length>expected||new Set(owners.map(a=>a.id)).size!==owners.length)throw Error('unexpected completion attempts');
 if(owners.length<expected||owners.some(a=>!a.taskArn))return {status:'PENDING'};
 if(new Set(owners.map(a=>a.taskArn)).size!==expected)throw Error('duplicate task ownership');
 for(const owner of owners){active(before);const o=await ports.observe(owner.taskArn!,signal);
  if(o.taskArn!==owner.taskArn)throw Error('completion task mismatch');
  if(o.lastStatus!=='STOPPED'){
   if(owner.stopped||!['PROVISIONING','PENDING','ACTIVATING','RUNNING','DEACTIVATING','STOPPING','DEPROVISIONING'].includes(o.lastStatus))
    throw Error('invalid completion task status');
   return {status:'PENDING'};
  }
  if(o.exitCode!==0)throw Error('worker did not exit successfully');
  if(!owner.stopped)return {status:'PENDING'}; // watchdog must release accounting
 }
 const key=scientificWorkKeyV2(w.experiment_id,w.configuration_hash,stage)+'/manifest.json';
 const found=await ports.manifest(key,signal);active(before);if(!found)return {status:'PENDING'};
 if(!found.version||found.version==='null'||found.version.length>1024||/[\x00-\x1f\x7f]/.test(found.version))throw Error('unversioned completion');
 const artifact:StageArtifactV2={stage,experiment_id:w.experiment_id,configuration_hash:w.configuration_hash,key,version_id:found.version,sha256:contentHash(found.bytes)};
 parseStageManifestV2(found.bytes,artifact,before.registration.envelope.stages[stage].imageDigest,w.dependencies);
 const after=await store.inspect(w.experiment_id);active(after);
 if(before.revision!==after.revision||before.digest!==after.digest||before.canonical!==after.canonical)throw Error('completion snapshot changed');
 await store.inspectWorkflow(w.experiment_id,w.configuration_hash,executionArn);active(after);
 return {status:'READY',artifact,revision:before.revision,digest:before.digest};
}
