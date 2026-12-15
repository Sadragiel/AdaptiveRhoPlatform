import {randomUUID} from 'node:crypto';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveTaskLifecycle,AdaptiveInput} from './adaptive-task-lifecycle.js';

/** Execute the ACTUAL C# controller's current target, not another scaling policy.
 * At most two new owners per pass. No cloud clients are created here. Publication,
 * verified input binding, funded grant and launch authorization remain host gates. */
export async function admitAdaptiveOwners(sessions:Pick<AdaptiveSessionStore,'inspect'|'apply'>,
  tasks:Pick<AdaptiveTaskLifecycle,'launch'>,campaign:string,inputForPlan:(plan:any,signal:AbortSignal)=>Promise<AdaptiveInput>,
  signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000),tokenFactory:()=>string=()=>randomUUID()) {
  const launched:{token:string;partition:number;fence:number}[]=[];
  for(let admission=0;admission<2;admission++){
    signal.throwIfAborted();const snapshot=await sessions.inspect(campaign,signal),s=JSON.parse(snapshot.canonical),c=s.Campaign,p=c.Boundary.Plan;
    const active=c.Starts.filter((t:any)=>!t.TaskStopped),now=clock();
    if(s.SchemaVersion!=='14B.adaptive-session.2'||p.CampaignId!==campaign||!Number.isSafeInteger(now)||now<0)throw Error('invalid adaptive admission state');
    if(s.Cancelled||c.Boundary.Stopped||c.Boundary.Pending!==null||c.Closures.some((v:any)=>v.EpochId===p.Parameters.EpochId)||now>=p.DeadlineUnixSeconds)
      return {status:'closed' as const,launched};
    if(active.some((t:any)=>!s.Tasks.some((v:any)=>v.Token===t.Token)))return {status:'unresolved' as const,launched};
    if(active.length>=p.Parameters.WorkerCount)return {status:'at-target' as const,launched};
    if(s.Revision>=256-2*active.length-6||c.Starts.length>=p.MaximumTotalStarts||
      c.Starts.reduce((n:number,t:any)=>n+t.ReservedMicroUsd,0)+c.PerStartReserveMicroUsd>c.MaximumReservedMicroUsd)
      return {status:'bounded' as const,launched};
    const partition=Array.from({length:p.LogicalPartitions},(_,i)=>i).find(i=>
      !c.Starts.some((t:any)=>t.EpochId===p.Parameters.EpochId&&t.Partition===i&&(!t.TaskStopped||t.Outcome!==2)));
    if(partition===undefined)return {status:'no-eligible-work' as const,launched};
    const input=await inputForPlan(structuredClone(p),signal),token=tokenFactory();
    if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)||token.length!==36)throw Error('invalid adaptive admission token');
    // The C# CAS and subsequent lifecycle both recheck all actual bounds. Never
    // recover a lost reservation reply into a new send in this pass.
    const result=await sessions.apply(campaign,{RequestId:'admit-'+token,ExpectedRevision:s.Revision,Operation:'reserve',
      ExpectedPlanHash:contentHash(Buffer.from(JSON.stringify(p))),NowUnixSeconds:now,Token:token,Partition:partition},signal);
    if(result.replayed||!result.reservation||result.reservation.Token!==token||result.reservation.Partition!==partition)
      throw Error('adaptive admission did not grant a new owner');
    await tasks.launch(campaign,token,input,signal);
    launched.push({token,partition,fence:result.reservation.Fence});
  }
  return {status:'pass-limit' as const,launched};
}
