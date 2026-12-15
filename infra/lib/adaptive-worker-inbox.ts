import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch,type AdaptiveInput} from './adaptive-task-lifecycle.js';
import {adaptiveProgressAcknowledgement,bindAdaptiveResultLocator} from './adaptive-result-publication.js';
import {validateAdaptiveProgress,validateAdaptiveProgressOrder} from './adaptive-scientific-worker.js';
import type {AdaptiveStoredSession} from './adaptive-session-store.js';

const digest=(s:string)=>contentHash(Buffer.from(s));
type Write=NonNullable<TransactWriteCommandInput['TransactItems']>[number];
export interface AdaptiveInboxBinding {dispatch:string;snapshot:AdaptiveStoredSession;taskId:string;maximumSamples:number;progressIntervalMilliseconds:number}
export interface AdaptiveInbox {
  guard(binding:AdaptiveInboxBinding,signal:AbortSignal):Promise<void>;
  claim(binding:AdaptiveInboxBinding,signal:AbortSignal):Promise<string>;
  append(binding:AdaptiveInboxBinding,canonical:string,signal:AbortSignal,result?:AdaptiveInput):Promise<string>;
}

/** Gateway-owned durable inbox, NOT a worker-side SDK. Explicit guards in every
 * transaction prevent a previously authenticated task from writing after cancel,
 * fence/epoch change, grant loss or stale watchdog. No write retry. */
export class DynamoAdaptiveWorkerInbox implements AdaptiveInbox {
  constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string,private readonly grantHash:string,
    private readonly clock=()=>Date.now()) {
    if(!table||grantHash.length!==71||!/^sha256:[a-f0-9]{64}$/.test(grantHash))throw Error('invalid adaptive inbox configuration');
  }
  private bound(b:AdaptiveInboxBinding,bootstrap:boolean){
    const d=parseAdaptiveDispatch(b.dispatch),s=JSON.parse(b.snapshot.canonical),p=s.Campaign?.Boundary?.Plan;
    const t=s.Campaign?.Starts?.find((x:any)=>x.Token===d.token),task=s.Tasks?.find((x:any)=>x.Token===d.token);
    const now=this.clock();
    if(!Number.isSafeInteger(now)||now<0||now>=d.deadline*1000||now<s.LastObservedUnixSeconds*1000||
      !Number.isSafeInteger(b.maximumSamples)||b.maximumSamples<2||b.maximumSamples>128||
      !Number.isSafeInteger(b.progressIntervalMilliseconds)||b.progressIntervalMilliseconds<100||b.progressIntervalMilliseconds>60000||
      s.SchemaVersion!=='14B.adaptive-session.2'||s.Cancelled||s.Campaign.Boundary.Stopped||(bootstrap&&s.Campaign.Boundary.Pending!==null)||
      s.Campaign.Closures.some((c:any)=>c.EpochId===d.epochId)||p?.CampaignId!==d.campaign||digest(JSON.stringify(p))!==d.planHash||
      p.Parameters.ExecutionProfileHash!==d.executionProfileHash||p.Parameters.ConfigurationHash!==d.configurationHash||
      p.Parameters.EpochId!==d.epochId||p.Parameters.ExperimentId!==d.experimentId||p.LogicalPartitions!==d.logicalPartitions||
      d.deadline>p.DeadlineUnixSeconds||!t||t.Fence!==d.fence||t.TaskStopped||t.Outcome!==0||t.PlanHash!==d.planHash||t.Partition!==d.partition||
      !task||task.Fence!==d.fence||task.TaskId!==b.taskId||digest(b.snapshot.canonical)!==b.snapshot.digest||
      b.snapshot.summary.id!==d.campaign)throw Error('adaptive inbox has no live fenced owner');
    return {d,s,now,pk:`ADAPTIVE_INBOX#${d.campaign}#${d.token}`};
  }
  private async get(pk:string,sk:string,signal:AbortSignal){return (await this.db.send(new GetCommand({TableName:this.table,Key:{pk,sk},ConsistentRead:true}),{abortSignal:signal})).Item;}
  private guards(b:AdaptiveInboxBinding,nowMilliseconds:number):Write[]{
    const d=parseAdaptiveDispatch(b.dispatch),s=b.snapshot.summary,now=Math.floor(nowMilliseconds/1000);
    return [{ConditionCheck:{TableName:this.table,Key:{pk:`ADAPTIVE_CAMPAIGN#${d.campaign}`,sk:'SESSION'},
      ConditionExpression:'digest = :digest AND grant_hash = :grant',ExpressionAttributeValues:{':digest':b.snapshot.digest,':grant':this.grantHash}}},
     {ConditionCheck:{TableName:this.table,Key:{pk:`ADAPTIVE_CAMPAIGN#${d.campaign}`,sk:'GRANT'},
      ConditionExpression:'grant_hash = :grant AND initial_session_hash = :initial AND funded = :yes AND cancelled = :no AND deadline = :deadline AND deadline > :now AND maximum_micro_usd = :budget AND per_start_micro_usd = :per AND maximum_starts = :starts AND maximum_workers = :workers AND runtime_hash = :runtime AND adaptive_launch_enabled = :yes AND maximum_progress_samples = :samples AND progress_interval_ms = :interval',
      ExpressionAttributeValues:{':grant':this.grantHash,':initial':b.snapshot.initialDigest,':yes':true,':no':false,':deadline':s.deadline,':now':now,
        ':budget':s.budget,':per':s.perStart,':starts':s.maxStarts,':workers':s.maxWorkers,':runtime':digest(JSON.stringify(d.runtime)),
        ':samples':b.maximumSamples,':interval':b.progressIntervalMilliseconds}}},
     {ConditionCheck:{TableName:this.table,Key:{pk:'WATCHDOG',sk:'HEALTH'},
      ConditionExpression:'last_success >= :fresh AND last_success <= :now AND adaptive_last_success >= :fresh AND adaptive_last_success <= :now AND adaptive_version = :version',
      ExpressionAttributeValues:{':fresh':now-90,':now':now,':version':'14B.adaptive-watchdog.1'}}}];
  }
  private async write(items:Write[],signal:AbortSignal){
    if(await this.db.config.maxAttempts()!==1)throw Error('adaptive inbox requires retries disabled');
    await this.db.send(new TransactWriteCommand({TransactItems:items}),{abortSignal:signal});
  }
  async guard(b:AdaptiveInboxBinding,signal:AbortSignal){const {now}=this.bound(b,false);await this.write(this.guards(b,now),signal);}
  async claim(binding:AdaptiveInboxBinding,signal:AbortSignal){
    const b=structuredClone(binding),{d,now,pk}=this.bound(b,true);
    const canonical=JSON.stringify({schemaVersion:'14B.adaptive-bootstrap.1',dispatch:b.dispatch,session:b.snapshot.canonical,taskId:b.taskId,
      progressIntervalMilliseconds:b.progressIntervalMilliseconds,maximumSamples:b.maximumSamples});
    if(Buffer.byteLength(canonical)>300000)throw Error('adaptive bootstrap oversized');
    await this.write([...this.guards(b,now),{Put:{TableName:this.table,Item:{pk,sk:'BOOTSTRAP',version:'14B.adaptive-inbox.1',
      canonical,digest:digest(canonical),task_id:b.taskId,dispatch_hash:digest(b.dispatch),deadline:d.deadline,
      maximum_samples:b.maximumSamples,interval_ms:b.progressIntervalMilliseconds,sequence:-1,final:false},ConditionExpression:'attribute_not_exists(pk)'}}],signal);
    // A lost reply is NOT reconciled into another bootstrap response/computation.
    return canonical;
  }
  async append(binding:AdaptiveInboxBinding,canonical:string,signal:AbortSignal,result?:AdaptiveInput){
    const b=structuredClone(binding),{d,pk}=this.bound(b,false),report=validateAdaptiveProgress(canonical,b.dispatch,b.taskId);
    const boot=await this.get(pk,'BOOTSTRAP',signal),t=report.Progress.Telemetry,sha=digest(canonical),sk=`SAMPLE#${String(t.Sequence).padStart(3,'0')}`;
    if(result!==undefined&&!t.Final)throw Error('adaptive non-final sample carries a result locator');
    const locator=result===undefined?undefined:bindAdaptiveResultLocator(d,result);
    const locatorCanonical=locator===undefined?undefined:JSON.stringify(locator);
    const ack=adaptiveProgressAcknowledgement(canonical,locator);
    const resultFields=locatorCanonical===undefined?{}:{result_canonical:locatorCanonical,result_digest:digest(locatorCanonical)};
    if(!boot||boot.version!=='14B.adaptive-inbox.1'||typeof boot.canonical!=='string'||digest(boot.canonical)!==boot.digest||
      boot.task_id!==b.taskId||boot.dispatch_hash!==digest(b.dispatch)||boot.deadline!==d.deadline||boot.maximum_samples!==b.maximumSamples||
      boot.interval_ms!==b.progressIntervalMilliseconds||!Number.isSafeInteger(boot.sequence)||boot.sequence < -1||boot.sequence>=b.maximumSamples||
      typeof boot.final!=='boolean')throw Error('adaptive bootstrap absent/corrupt');
    const prior=await this.get(pk,sk,signal);
    if(prior){
      if(prior.version!=='14B.adaptive-sample.1'||prior.canonical!==canonical||prior.digest!==sha||prior.result_canonical!==locatorCanonical||prior.result_digest!==resultFields.result_digest||boot.sequence<t.Sequence)
        throw Error('conflicting adaptive sample replay');
      // No mutation on replay, but atomically recheck current grant/session/health
      // before ACK; the gateway's earlier read alone is not enough.
      await this.guard(b,signal);return ack;
    }
    let latest:any;
    if(boot.sequence>=0){const row=await this.get(pk,`SAMPLE#${String(boot.sequence).padStart(3,'0')}`,signal);
      if(!row||row.version!=='14B.adaptive-sample.1'||typeof row.canonical!=='string'||digest(row.canonical)!==row.digest)throw Error('adaptive sample history corrupt');
      latest=validateAdaptiveProgress(row.canonical,b.dispatch,b.taskId);
      if(latest.Progress.Telemetry.Sequence!==boot.sequence||latest.Progress.Telemetry.Final!==boot.final)throw Error('adaptive inbox cursor mismatch');
    }else if(boot.final)throw Error('adaptive inbox final without history');
    const {now}=this.bound(b,false);validateAdaptiveProgressOrder(report,latest,b.maximumSamples,now,d.deadline);
    await this.write([...this.guards(b,now),{Update:{TableName:this.table,Key:{pk,sk:'BOOTSTRAP'},
      UpdateExpression:'SET #seq = :next, #final = :final',ConditionExpression:'#seq = :old AND #final = :no AND digest = :digest AND task_id = :task',
      ExpressionAttributeNames:{'#seq':'sequence','#final':'final'},ExpressionAttributeValues:{':old':boot.sequence,':next':t.Sequence,':no':false,':final':t.Final,':digest':boot.digest,':task':b.taskId}}},
     {Put:{TableName:this.table,Item:{pk,sk,version:'14B.adaptive-sample.1',canonical,digest:sha,received_at:now,...resultFields},ConditionExpression:'attribute_not_exists(pk)'}}],signal);
    return ack;
  }
}
