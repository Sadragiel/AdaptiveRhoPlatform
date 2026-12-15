import {contentHash} from './cloud-worker-contract.js';
import {observeAdaptiveInbox} from './adaptive-inbox-observer.js';
import {admitAdaptiveOwners} from './adaptive-owner-admission.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveInboxReader} from './adaptive-inbox-reader.js';
import type {AdaptiveTaskLifecycle,AdaptiveInput} from './adaptive-task-lifecycle.js';

type Sessions=Pick<AdaptiveSessionStore,'inspect'|'inspectEffect'|'fundingStatus'|'apply'>;
export interface AdaptiveCampaignPorts {
 sessions:Sessions;tasks:Pick<AdaptiveTaskLifecycle,'reconcile'|'discover'|'launch'>;inbox:AdaptiveInboxReader;
 collect:(campaign:string,token:string,signal:AbortSignal)=>Promise<unknown>;
 inputForPlan:(plan:any,signal:AbortSignal)=>Promise<AdaptiveInput>;
 /** Trusted host estimate, never a worker/queue field; source binding is a host gate. */
 estimatedCostMicroUsd:(signal:AbortSignal)=>Promise<number>;
}
/** Bounded host pass. No timers, cloud client construction, funding, deploy, or
 * autonomous repeated run. C# remains sole decision/state-transition authority.
 * Scheduler authorization/whole-run deadline must wrap this LOCAL composition. */
export async function adaptiveCampaignTick(ports:AdaptiveCampaignPorts,campaign:string,signal:AbortSignal,
 clock=()=>Date.now(),tokenFactory?:()=>string){
 const {sessions,tasks}=ports;
 const inspect=async()=>{signal.throwIfAborted();const snap=await sessions.inspect(campaign,signal),s=JSON.parse(snap.canonical);
  if(s.SchemaVersion!=='14B.adaptive-session.2'||s.Campaign.Boundary.Plan.CampaignId!==campaign||s.Campaign.Starts.length>16)throw Error('invalid adaptive tick state');return s;};
 let s=await inspect();
 // Never infer STOPPED from lost telemetry/lease expiry or a stop request.
 for(const ticket of s.Campaign.Starts.filter((t:any)=>!t.TaskStopped)){
  const task=s.Tasks.find((t:any)=>t.Token===ticket.Token);
  if(task)await tasks.reconcile(campaign,ticket.Token,task.TaskId,signal);
  else if(await sessions.inspectEffect(campaign,'DISPATCH',ticket.Token,signal))await tasks.discover(campaign,ticket.Token,signal);
  else return {status:'unresolved-reservation' as const}; // Lost reservation ACK is NOT permission to send.
 }
 s=await inspect();let c=s.Campaign,p=c.Boundary.Plan;
 for(const ticket of c.Starts.filter((t:any)=>t.EpochId===p.Parameters.EpochId&&t.TaskStopped&&t.Outcome===0))
  await ports.collect(campaign,ticket.Token,signal); // Math failure throws; no fabricated failed/succeeded outcome.
 s=await inspect();c=s.Campaign;p=c.Boundary.Plan;
 const funding=await sessions.fundingStatus(campaign,signal),now=clock();
 if(!Number.isSafeInteger(now)||now<0)throw Error('invalid adaptive tick clock');
 if(s.Cancelled||c.Boundary.Stopped||!funding.funded||funding.cancelled||!funding.launchEnabled||now>=funding.deadline*1000)
  return {status:'halted' as const}; // Reconciliation above still runs when admission is closed.
 let observation;
 if(c.Starts.some((t:any)=>!t.TaskStopped)){
  observation=await observeAdaptiveInbox(sessions,ports.inbox,campaign,await ports.estimatedCostMicroUsd(signal),signal,clock);
  if(observation.status==='history-limited')return {status:'history-limited' as const,observation};
  s=await inspect();c=s.Campaign;p=c.Boundary.Plan;
 }
 const apply=async(operation:string,extra:Record<string,unknown>={})=>{
  const current=await inspect(),plan=current.Campaign.Boundary.Plan;
  await sessions.apply(campaign,{RequestId:'tick-'+operation+'-'+current.Revision,ExpectedRevision:current.Revision,Operation:operation,
   ExpectedPlanHash:contentHash(Buffer.from(JSON.stringify(plan))),NowUnixSeconds:Math.floor(clock()/1000),...extra},signal);
  // Lost mutation replies propagate. A later pass re-inspects durable state; it
  // never repeats this command blindly or manufactures permission to dispatch.
 };
 const active=c.Starts.some((t:any)=>!t.TaskStopped),work=c.Starts.filter((t:any)=>t.EpochId===p.Parameters.EpochId);
 if(work.some((t:any)=>t.TaskStopped&&t.Outcome===0))throw Error('adaptive collector did not resolve stopped work');
 const complete=Array.from({length:p.LogicalPartitions},(_,i)=>i).every(i=>work.some((t:any)=>t.Partition===i&&t.Outcome===1));
 const closed=c.Closures.find((e:any)=>e.EpochId===p.Parameters.EpochId);
 if(c.Boundary.Pending!==null){
  if(active)return {status:'draining' as const,observation};
  // Keep enough history for close/activate, reserve+attach+stop+accept for EACH
  // new logical owner, and a final close. Do not activate an unfinishable epoch.
  // C# additionally enforces maximum epochs and all immutable campaign bounds.
  const reserve=c.Starts.reduce((n:number,t:any)=>n+t.ReservedMicroUsd,0),target=c.Boundary.Pending.Target;
  const requiredEvents=(closed?0:1)+1+4*target.LogicalPartitions+1;
  if(s.Revision>256-requiredEvents||p.MaximumTotalStarts-c.Starts.length<target.LogicalPartitions||
    Math.floor((c.MaximumReservedMicroUsd-reserve)/c.PerStartReserveMicroUsd)<target.LogicalPartitions)
   return {status:'bounded' as const,observation};
  if(!closed)await apply('close',{Succeeded:complete,Reason:complete?'validated-before-adaptation':'resolved-before-adaptation'});
  await apply('activate');
 }else if(!active&&(closed||complete)){
  if(!closed)await apply('close',{Succeeded:true,Reason:'independently-validated-partitions'});
  return {status:closed&&!closed.Completed?'closed-incomplete' as const:'completed' as const,observation};
 }
 const admission=await admitAdaptiveOwners(sessions,tasks,campaign,ports.inputForPlan,signal,()=>Math.floor(clock()/1000),tokenFactory);
 if(admission.status==='bounded')return {status:'bounded' as const,observation,admission};
 if(admission.status==='unresolved')return {status:'unresolved-reservation' as const,observation,admission};
 if(admission.status==='closed')return {status:'halted' as const,observation,admission};
 return {status:'progress' as const,observation,admission};
}
