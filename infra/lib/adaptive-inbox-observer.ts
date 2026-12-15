import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveInboxReader} from './adaptive-inbox-reader.js';

const hash=(x:unknown)=>contentHash(Buffer.from(JSON.stringify(x)));
type Sessions=Pick<AdaptiveSessionStore,'inspect'|'inspectEffect'|'fundingStatus'|'apply'>;
export interface AdaptiveObserverPass {
  schemaVersion:'14B.adaptive-observer-pass.1';campaign:string;status:'waiting'|'idle'|'halted'|'draining'|'history-limited'|'applied'|'reconciled';
  beforeHash:string;afterHash:string;observedAt:number;estimatedCostMicroUsd:number;
  samples:{token:string;sequence:number;sha256:string;bootstrapHash:string}[];
  command:Record<string,unknown>|null;
}

/** Trusted host-only pass. It consumes authenticated immutable inbox rows and
 * commits one actual C# observe command. No worker count heuristic in TypeScript,
 * no dispatch, cancellation, grants or terminal-state invention. */
export async function observeAdaptiveInbox(sessions:Sessions,inbox:AdaptiveInboxReader,campaign:string,
  estimatedCostMicroUsd:number,signal:AbortSignal,clock=()=>Date.now()):Promise<AdaptiveObserverPass> {
  signal.throwIfAborted();const start=clock(),before=await sessions.inspect(campaign,signal),s=JSON.parse(before.canonical),c=s.Campaign,p=c.Boundary.Plan;
  if(s.SchemaVersion!=='14B.adaptive-session.2'||!s.Telemetry||p.CampaignId!==campaign||
    !Number.isSafeInteger(estimatedCostMicroUsd)||estimatedCostMicroUsd<0||estimatedCostMicroUsd>10000000||
    estimatedCostMicroUsd/1000000<s.LastEstimatedCostUsd||!Number.isSafeInteger(start)||start<0)throw Error('invalid adaptive observer input');
  const receipt:AdaptiveObserverPass={schemaVersion:'14B.adaptive-observer-pass.1',campaign,status:'waiting',beforeHash:before.digest,afterHash:before.digest,
    observedAt:start,estimatedCostMicroUsd,samples:[],command:null};
  const done=(status:AdaptiveObserverPass['status'])=>({...receipt,status});
  const f=await sessions.fundingStatus(campaign,signal);
  if(s.Cancelled||c.Boundary.Stopped||!f.funded||f.cancelled||!f.launchEnabled||start>=f.deadline*1000)return done('halted');
  if(c.Boundary.Pending!==null||c.Closures.some((v:any)=>v.EpochId===p.Parameters.EpochId))return done('draining');
  const active=c.Starts.filter((t:any)=>!t.TaskStopped),policy=s.Telemetry.Policy;
  if(active.length===0)return done('idle');
  if(active.length>2)throw Error('adaptive observer active limit');
  if(s.Revision>=256-2*active.length-3)return done('history-limited');
  if(start-s.Telemetry.LastRoundUnixMilliseconds<policy.MinimumWindowMilliseconds)return done('waiting');
  const reports:any[]=[];let allFresh=true,anyNewFinal=false,stale=false,future=false;
  for(const t of active.sort((a:any,b:any)=>a.Token.localeCompare(b.Token))){
    const task=s.Tasks.find((v:any)=>v.Token===t.Token),previous=s.Telemetry.LastSeen.find((v:any)=>v.Progress.Token===t.Token);
    if(t.Outcome!==0||!task){allFresh=false;continue;}
    const effect=await sessions.inspectEffect(campaign,'DISPATCH',t.Token,signal);
    if(!effect)throw Error('attached adaptive owner lacks dispatch');const d=parseAdaptiveDispatch(effect.canonical);
    if(contentHash(Buffer.from(effect.canonical))!==effect.digest||d.planHash!==hash(p)||d.campaign!==campaign||d.token!==t.Token||
      d.fence!==t.Fence||d.partition!==t.Partition||hash(d.runtime)!==f.runtimeHash)throw Error('adaptive observer dispatch mismatch');
    const snapshot=await inbox.latest(effect.canonical,task.TaskId,signal),sample=snapshot?.sample;
    if(!sample){if(previous)throw Error('adaptive inbox regressed after observation');allFresh=false;continue;}
    const r=JSON.parse(sample.canonical),sequence=r.Progress.Telemetry.Sequence;
    if(previous&&(sequence<previous.Progress.Telemetry.Sequence||
      (sequence===previous.Progress.Telemetry.Sequence&&JSON.stringify(r)!==JSON.stringify(previous))))throw Error('adaptive observation replay conflict');
    const isNew=!previous||sequence>previous.Progress.Telemetry.Sequence;
    future ||= r.GeneratedAtUnixMilliseconds>start;
    stale ||= !sample.final&&start-r.GeneratedAtUnixMilliseconds>policy.MaximumAgeMilliseconds;
    allFresh &&= isNew&&!sample.final&&start-r.GeneratedAtUnixMilliseconds<=policy.MaximumAgeMilliseconds;
    anyNewFinal ||= isNew&&sample.final;
    reports.push(r);receipt.samples.push({token:t.Token,sequence,sha256:sample.sha256,bootstrapHash:snapshot!.bootstrapHash});
  }
  // Waiting for a still-fresh cohort must not reset the reducer baseline. Safety
  // cost thresholds and genuinely stale owners may produce incomplete rounds.
  const reserved=s.Bounds.ReservedOverheadPolicy;
  if(reserved!=null&&(reserved.SchemaVersion!=='14B.reserved-overhead-policy.1'||
    !Number.isSafeInteger(reserved.FixedReservedMicroUsd)||reserved.FixedReservedMicroUsd<0||
    reserved.FixedReservedMicroUsd>=c.MaximumReservedMicroUsd||reserved.MaximumMicroUsd!==c.MaximumReservedMicroUsd||
    estimatedCostMicroUsd<reserved.FixedReservedMicroUsd))throw Error('invalid observer reserved-overhead policy');
  // Match the C# policy: full cost for hard stop, discretionary cost ONLY for
  // soft scale-down. Otherwise a fixed reserve above80% turns every duplicate
  // poll into an incomplete observation and destroys the throughput baseline.
  const softCost=reserved?estimatedCostMicroUsd-reserved.FixedReservedMicroUsd:estimatedCostMicroUsd,
    softBudget=reserved?c.MaximumReservedMicroUsd-reserved.FixedReservedMicroUsd:c.MaximumReservedMicroUsd;
  const costSafety=estimatedCostMicroUsd/1000000>s.LastEstimatedCostUsd&&
    (estimatedCostMicroUsd>=c.MaximumReservedMicroUsd*s.Bounds.BudgetStopFraction||softCost>=softBudget*s.Bounds.BudgetScaleDownFraction);
  if(future||(!allFresh&&!anyNewFinal&&!stale&&!costSafety))return done('waiting');
  const now=clock();
  if(now<start||now-start>5000||now>=p.DeadlineUnixSeconds*1000||start<s.LastObservedUnixSeconds*1000)throw Error('adaptive observer snapshot expired');
  const command:Record<string,unknown>={ExpectedRevision:s.Revision,Operation:'observe',ExpectedPlanHash:hash(p),NowUnixSeconds:Math.floor(start/1000),
    ExecutionProfileHash:p.Parameters.ExecutionProfileHash,Observation:{SchemaVersion:'14B.telemetry-round.1',ObservedAtUnixMilliseconds:start,
      EstimatedCostUsd:estimatedCostMicroUsd/1000000,Reports:reports}};
  command.RequestId='inbox-'+hash(command).slice(7);receipt.command=command;
  try{
    const applied=await sessions.apply(campaign,command,signal);receipt.afterHash=applied.state.digest;
    return done(applied.replayed?'reconciled':'applied');
  }catch(error){
    if(/AccessDenied|Unauthorized/.test((error as Error).name))throw error;
    // Read-only resolution of a lost commit ACK, never a second apply. Exact
    // command-derived request ID is durable in the same CAS as telemetry state.
    const current=await sessions.inspect(campaign,signal),state=JSON.parse(current.canonical);
    if(!state.Requests.some((r:any)=>r.RequestId===command.RequestId))throw error;
    receipt.afterHash=current.digest;return done('reconciled');
  }
}
