import {GetCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch,type AdaptiveInput} from './adaptive-task-lifecycle.js';
import {bindAdaptiveResultLocator} from './adaptive-result-publication.js';
import {validateAdaptiveProgress} from './adaptive-scientific-worker.js';
import type {AdaptiveBootstrap} from './adaptive-worker-http.js';

const hash=(s:string)=>contentHash(Buffer.from(s));
const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('unexpected adaptive inbox fields');};
export interface AdaptiveInboxSnapshot {
  bootstrap:AdaptiveBootstrap;bootstrapHash:string;
  sample:null|{canonical:string;sha256:string;receivedAt:number;sequence:number;final:boolean;result?:AdaptiveInput};
}
export interface AdaptiveInboxReader {latest(dispatch:string,taskId:string,signal:AbortSignal):Promise<AdaptiveInboxSnapshot|null>}

/** Strong reads of a cursor and its immutable sample, not an inbox writer.
 * A later cursor advance is harmless: the selected sequence remains immutable.
 * Session CAS in the observer rejects concurrent controller/epoch changes. */
export class DynamoAdaptiveInboxReader implements AdaptiveInboxReader {
  constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string,
    private readonly bounds:{maximumSamples:number;progressIntervalMilliseconds:number}) {
    this.bounds={...bounds};
    if(!table||!Number.isSafeInteger(bounds.maximumSamples)||bounds.maximumSamples<2||bounds.maximumSamples>128||
      !Number.isSafeInteger(bounds.progressIntervalMilliseconds)||bounds.progressIntervalMilliseconds<100||bounds.progressIntervalMilliseconds>60000)
      throw Error('invalid adaptive inbox reader configuration');
  }
  async latest(dispatch:string,taskId:string,signal:AbortSignal):Promise<AdaptiveInboxSnapshot|null> {
    const d=parseAdaptiveDispatch(dispatch);signal.throwIfAborted();
    if(await this.db.config.maxAttempts()!==1)throw Error('adaptive inbox reads require retries disabled');
    if(taskId.length!==99||!taskId.startsWith(d.runtime.cluster.replace(':cluster/',':task/')+'/')||!/\/[a-f0-9]{32}$/.test(taskId)||/[\r\n]/.test(taskId))throw Error('invalid adaptive inbox task');
    const pk=`ADAPTIVE_INBOX#${d.campaign}#${d.token}`;
    const get=async(sk:string)=>(await this.db.send(new GetCommand({TableName:this.table,Key:{pk,sk},ConsistentRead:true}),{abortSignal:signal})).Item;
    const row=await get('BOOTSTRAP');if(!row)return null;
    if(row.version!=='14B.adaptive-inbox.1'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>300000||hash(row.canonical)!==row.digest||
      row.dispatch_hash!==hash(dispatch)||row.task_id!==taskId||row.deadline!==d.deadline||row.maximum_samples!==this.bounds.maximumSamples||
      row.interval_ms!==this.bounds.progressIntervalMilliseconds||!Number.isSafeInteger(row.sequence)||row.sequence < -1||row.sequence>=this.bounds.maximumSamples||
      typeof row.final!=='boolean'||(row.sequence===-1&&row.final))throw Error('corrupt adaptive bootstrap cursor');
    const b=JSON.parse(row.canonical) as AdaptiveBootstrap;
    exact(b,['schemaVersion','dispatch','session','taskId','maximumSamples','progressIntervalMilliseconds']);
    if(JSON.stringify(b)!==row.canonical||b.schemaVersion!=='14B.adaptive-bootstrap.1'||b.dispatch!==dispatch||b.taskId!==taskId||
      b.maximumSamples!==row.maximum_samples||b.progressIntervalMilliseconds!==row.interval_ms||typeof b.session!=='string'||Buffer.byteLength(b.session)>262144)
      throw Error('unbound adaptive bootstrap');
    const s=JSON.parse(b.session),p=s.Campaign?.Boundary?.Plan,t=s.Campaign?.Starts?.find((v:any)=>v.Token===d.token),binding=s.Tasks?.find((v:any)=>v.Token===d.token);
    if(JSON.stringify(s)!==b.session||s.SchemaVersion!=='14B.adaptive-session.2'||s.Cancelled||s.Campaign.Boundary.Stopped||s.Campaign.Boundary.Pending!==null||
      hash(JSON.stringify(p))!==d.planHash||p.CampaignId!==d.campaign||p.Parameters.ExecutionProfileHash!==d.executionProfileHash||
      p.Parameters.ExperimentId!==d.experimentId||p.Parameters.ConfigurationHash!==d.configurationHash||p.Parameters.EpochId!==d.epochId||
      p.LogicalPartitions!==d.logicalPartitions||p.DeadlineUnixSeconds<d.deadline||!t||t.TaskStopped||t.Outcome!==0||t.PlanHash!==d.planHash||
      t.Fence!==d.fence||t.Partition!==d.partition||!binding||binding.TaskId!==taskId||binding.Fence!==d.fence)throw Error('adaptive bootstrap ownership mismatch');
    const result:AdaptiveInboxSnapshot={bootstrap:b,bootstrapHash:row.digest,sample:null};
    if(row.sequence===-1)return result;
    const sample=await get(`SAMPLE#${String(row.sequence).padStart(3,'0')}`);
    if(!sample||sample.version!=='14B.adaptive-sample.1'||typeof sample.canonical!=='string'||hash(sample.canonical)!==sample.digest||
      !Number.isSafeInteger(sample.received_at)||sample.received_at<0||sample.received_at>=d.deadline*1000)throw Error('adaptive inbox sample missing/corrupt');
    const report=validateAdaptiveProgress(sample.canonical,dispatch,taskId),telemetry=report.Progress.Telemetry;
    if(telemetry.Sequence!==row.sequence||telemetry.Final!==row.final||report.GeneratedAtUnixMilliseconds>sample.received_at+2000||
      report.GeneratedAtUnixMilliseconds>=d.deadline*1000)throw Error('adaptive inbox sample does not match cursor');
    let locator:AdaptiveInput|undefined;
    if(sample.result_canonical!==undefined||sample.result_digest!==undefined){
      if(!row.final||typeof sample.result_canonical!=='string'||Buffer.byteLength(sample.result_canonical)>4096||
        hash(sample.result_canonical)!==sample.result_digest)throw Error('corrupt adaptive sample result locator');
      locator=bindAdaptiveResultLocator(d,JSON.parse(sample.result_canonical));
      if(JSON.stringify(locator)!==sample.result_canonical)throw Error('noncanonical adaptive sample result locator');
    }
    result.sample={canonical:sample.canonical,sha256:sample.digest,receivedAt:sample.received_at,sequence:row.sequence,final:row.final,
      ...(locator?{result:locator}:{})};
    return result;
  }
}

/** Reconstruct the worker assignment from the trusted bootstrap, not from a
 * claimed result. Runtime inventory hash comes from the approved image manifest. */
export function adaptiveInboxExpectation(snapshot:AdaptiveInboxSnapshot,runtimeInventoryHash:string,resultHash:string) {
  const b=snapshot.bootstrap,d=parseAdaptiveDispatch(b.dispatch),sample=snapshot.sample;
  for(const h of [runtimeInventoryHash,resultHash])if(typeof h!=='string'||h.length!==71||!/^sha256:[a-f0-9]{64}$/.test(h))throw Error('invalid adaptive result pin');
  if(!sample?.final||hash(sample.canonical)!==sample.sha256)throw Error('adaptive final durable sample absent');
  const report=validateAdaptiveProgress(sample.canonical,b.dispatch,b.taskId);if(!report.Progress.Telemetry.Final)throw Error('adaptive final sample mismatch');
  const assignment={SchemaVersion:'14B.adaptive-worker-assignment.1',State:JSON.parse(b.session),Token:d.token,Fence:d.fence,TaskId:b.taskId,
    PlanHash:d.planHash,ExecutionProfileHash:d.executionProfileHash,DeadlineUnixSeconds:d.deadline,
    ProgressIntervalMilliseconds:b.progressIntervalMilliseconds,MaximumSamples:b.maximumSamples};
  return {dispatch:b.dispatch,taskId:b.taskId,assignmentHash:hash(JSON.stringify(assignment)),runtimeInventoryHash,finalObservationHash:sample.sha256,resultHash};
}
