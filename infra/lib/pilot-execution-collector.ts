import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';import {parseScientificBoundWorkV2} from './scientific-work-contract-v2.js';
import {contentHash} from './cloud-worker-contract.js';import {decodePilotExecutionEnvelope,type PilotExecutionFile} from './pilot-execution-envelope.js';
export async function collectPilotExecution(store:Pick<ScientificCampaignStoreV2,'inspect'|'inspectDispatch'|'inspectExecutionReport'>,body:string,ports:{read(key:string,version:string,signal:AbortSignal):Promise<Uint8Array>;observe(taskArn:string,signal:AbortSignal):Promise<{taskArn:string;lastStatus:string;exitCode:number}>},signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const work=parseScientificBoundWorkV2(body,'execution'),before=await store.inspect(work.experiment_id),active=()=>{const now=clock();signal.throwIfAborted();if(now>=before.state.deadline||before.state.cancelled)throw Error('pilot collection inactive');};active();
 const owners=before.state.attempts.filter(x=>x.stage==='execution');if(owners.length!==2||owners.some(x=>!x.stopped||!x.taskArn))throw Error('pilot collector requires two stopped execution tasks');
 const members=[];const shards=new Set<number>();let profile='';let total=0;
 for(const owner of owners){const observed=await ports.observe(owner.taskArn!,signal);if(observed.taskArn!==owner.taskArn||observed.lastStatus!=='STOPPED'||observed.exitCode!==0)throw Error('pilot task stop not verified');
  const binding=await store.inspectDispatch(body,'execution',owner.id),settings=await ports.read(binding.dispatch.settings.key,binding.dispatch.settings.version_id,signal);if(settings.length!==binding.dispatch.settings.bytes||contentHash(settings)!==binding.dispatch.settings.sha256)throw Error('pilot dispatch settings mismatch');
  const config=JSON.parse(Buffer.from(settings).toString('utf8'));if(config.schema_version!=='pilot-execution-dispatch.1'||![0,1].includes(config.shard)||shards.has(config.shard))throw Error('pilot shard dispatch mismatch');
  const handoff=await store.inspectExecutionReport(body,owner.id,owner.taskArn!),envelopeBytes=await ports.read(handoff.report.key,handoff.report.version_id,signal);if(envelopeBytes.length!==handoff.report.bytes||contentHash(envelopeBytes)!==handoff.report.sha256)throw Error('pilot envelope integrity mismatch');
  const envelope=decodePilotExecutionEnvelope(envelopeBytes,{campaign:work.experiment_id,configurationHash:work.configuration_hash,attempt:owner.id,taskArn:owner.taskArn!,shard:config.shard},before.registration.envelope.pilotTiming?.version==='14B.pilot-timing.3');if(envelope.settings_sha256!==binding.dispatch.settings.sha256)throw Error('pilot envelope settings mismatch');
  if(profile&&profile!==envelope.profile_hash)throw Error('pilot execution profiles differ');profile=envelope.profile_hash;const files=new Map<string,Uint8Array>();
  const filesToRead:readonly PilotExecutionFile[]=envelope.files;
  total+=filesToRead.reduce((n,file)=>n+file.bytes,0);
  if(total>128*1024*1024)throw Error('pilot collection exceeds byte bound');
  for(let offset=0;offset<filesToRead.length;offset+=4){
   const batch=await Promise.allSettled(filesToRead.slice(offset,offset+4).map(async file=>{
    const bytes=await ports.read(file.key,file.version_id,signal);
    if(bytes.length!==file.bytes||contentHash(bytes)!==file.sha256)throw Error('pilot file integrity mismatch');
    return [file.path,bytes] as const;
   }));
   for(const read of batch){if(read.status==='rejected')throw read.reason;files.set(...read.value);}
  }
  const results=files.get(`shards/pilot-shard-${config.shard}-results.json`);if(!results||!Array.isArray(JSON.parse(Buffer.from(results).toString('utf8')))||JSON.parse(Buffer.from(results).toString('utf8')).length!==44)throw Error('pilot shard results absent');
  shards.add(config.shard);members.push(Object.freeze({attempt:owner.id,taskArn:owner.taskArn!,inputDigest:binding.inputDigest,claimDigest:handoff.claimDigest,reportDigest:handoff.digest,shard:config.shard as 0|1,envelope,files}));}
 const after=await store.inspect(work.experiment_id);active();if(after.revision!==before.revision||after.digest!==before.digest)throw Error('pilot collection snapshot changed');
 return Object.freeze({members:Object.freeze(members),profileHash:profile,campaignRevision:before.revision,campaignDigest:before.digest});
}
