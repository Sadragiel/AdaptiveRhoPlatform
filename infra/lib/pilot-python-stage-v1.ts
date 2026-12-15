import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import type {ScientificHostV2} from './scientific-worker-bootstrap-v2.js';
import {bootstrapScientificWorkerV2} from './scientific-worker-bootstrap-v2.js';
import type {MetadataReader} from './epoch-worker-bootstrap.js';
import {readTaskMetadata} from './epoch-worker-bootstrap.js';
import type {PilotStageRuntime} from './pilot-stage-handler.js';
import {pilotCloudStageHandler} from './pilot-cloud-stage-handler.js';
import {publishScientificResultV2} from './scientific-result-publisher-v2.js';
import {parseScientificBoundWorkV2} from './scientific-work-contract-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {pilotReductionHandler} from './pilot-reduction-handler.js';

export type PilotCloudStage='generation'|'evaluation'|'training'|'selection'|'reduction';
/** Existing campaign fencing/publication with the new pilot math adapter.
 * Semantic acceptance stays in the separately pinned validator callback. */
export async function runPilotPythonStageV1(store:ScientificCampaignStoreV2,body:string,stage:PilotCloudStage,
  attempt:string,host:ScientificHostV2,runtime:PilotStageRuntime,
  objects:{read(key:string,version:string,signal?:AbortSignal):Promise<Uint8Array>;
    putIfAbsent(key:string,bytes:Uint8Array,signal:AbortSignal):Promise<string>},
  signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000),metadata:MetadataReader=readTaskMetadata){
  signal.throwIfAborted();const work=parseScientificBoundWorkV2(body,stage),handler=stage==='reduction'
    ? pilotReductionHandler(runtime):pilotCloudStageHandler(runtime,stage);
  return bootstrapScientificWorkerV2(store,body,stage,attempt,host,objects.read.bind(objects),signal,
    async(workspace,current,configuration)=>{
      const output=await handler(workspace,current,configuration),files:{path:string;bytes:Uint8Array}[]=[];
      for(const file of output.files){
        current.throwIfAborted();const bytes=await readFile(join(output.directory,file.path));
        if(bytes.length!==file.bytes||contentHash(bytes)!==file.sha256)throw Error('pilot output changed before publication');
        files.push({path:file.path,bytes});
      }
      files.push({path:'pilot-stage-receipt.json',bytes:output.receiptBytes});
      const artifact=await publishScientificResultV2(body,stage,host.image_digest,files,{
        read:objects.read.bind(objects),putIfAbsent:objects.putIfAbsent.bind(objects),
        async guard(){current.throwIfAborted();const snapshot=await store.inspect(work.experiment_id);
          const owner=snapshot.state.attempts.find(a=>a.id===attempt);
          if(snapshot.state.cancelled||clock()>=snapshot.state.deadline||!owner||owner.stopped||!owner.taskArn)throw Error('inactive pilot publication owner');
          await store.inspectWorkerClaim(body,stage,attempt,owner.taskArn);}
      },current);
      return {output,artifact};
    },clock,metadata);
}
