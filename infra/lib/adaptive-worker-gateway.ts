import {contentHash} from './cloud-worker-contract.js';
import {validateAdaptiveProgress} from './adaptive-scientific-worker.js';
import {bindAdaptiveResultLocator} from './adaptive-result-publication.js';
import {authenticateAdaptiveWorker,type AdaptiveGatewayIdentity,type AdaptiveGatewayContext} from './adaptive-worker-auth.js';
import {parseAdaptiveDispatch,validateAdaptiveTask} from './adaptive-task-lifecycle.js';
import type {Task} from '@aws-sdk/client-ecs';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveInbox} from './adaptive-worker-inbox.js';

type Sessions=Pick<AdaptiveSessionStore,'inspect'|'inspectEffect'|'fundingStatus'>;
/** Local-composable handler logic, not exported/deployed as a Lambda handler yet.
 * Describe must use a fresh authoritative ECS response, never worker metadata. */
export function adaptiveWorkerGateway(config:AdaptiveGatewayIdentity,ports:{sessions:Sessions;inbox:AdaptiveInbox;
  describe:(taskId:string,signal:AbortSignal)=>Promise<Task>},bounds:{maximumSamples:number;progressIntervalMilliseconds:number},clock=()=>Date.now()) {
  config=structuredClone(config);bounds={...bounds};
  if(!Number.isSafeInteger(bounds.maximumSamples)||bounds.maximumSamples<2||bounds.maximumSamples>128||
    !Number.isSafeInteger(bounds.progressIntervalMilliseconds)||bounds.progressIntervalMilliseconds<100||bounds.progressIntervalMilliseconds>60000)
    throw Error('invalid adaptive gateway sampling envelope');
  return async(event:unknown,context:AdaptiveGatewayContext,signal:AbortSignal)=>{
    signal.throwIfAborted();const start=clock(),auth=authenticateAdaptiveWorker(event,context,config,start),r=auth.request;
    const effect=await ports.sessions.inspectEffect(r.campaign,'DISPATCH',r.token,signal);
    if(!effect||effect.digest!==r.dispatchHash||contentHash(Buffer.from(effect.canonical))!==r.dispatchHash)throw Error('adaptive authenticated dispatch mismatch');
    const d=parseAdaptiveDispatch(effect.canonical);
    if(d.campaign!==r.campaign||d.token!==r.token||JSON.stringify(d.runtime)!==JSON.stringify(config.runtime))throw Error('adaptive gateway runtime mismatch');
    const snapshot=await ports.sessions.inspect(r.campaign,signal),s=JSON.parse(snapshot.canonical),p=s.Campaign.Boundary.Plan;
    const t=s.Campaign.Starts.find((x:any)=>x.Token===r.token),b=s.Tasks.find((x:any)=>x.Token===r.token);
    const grant=await ports.sessions.fundingStatus(r.campaign,signal),task=validateAdaptiveTask(d,await ports.describe(auth.taskId,signal),Math.floor(clock()/1000));
    const now=clock();
    if(now<start||now-start>5000||now>=d.deadline*1000||now>=grant.deadline*1000||task.taskArn!==auth.taskId||
      task.createdAt!.getTime()<effect.createdAt*1000||!grant.funded||grant.cancelled||!grant.launchEnabled||grant.runtimeHash!==contentHash(Buffer.from(JSON.stringify(d.runtime)))||
      s.Cancelled||s.Campaign.Boundary.Stopped||(['bootstrap','ready'].includes(r.operation)&&s.Campaign.Boundary.Pending!==null)||
      p.CampaignId!==r.campaign||contentHash(Buffer.from(JSON.stringify(p)))!==d.planHash||
      !t||t.TaskStopped||t.Outcome!==0||t.Fence!==d.fence||t.PlanHash!==d.planHash||
      (b&&(b.Fence!==d.fence||b.TaskId!==auth.taskId))||s.Campaign.Closures.some((c:any)=>c.EpochId===d.epochId))
      throw Error('adaptive task no longer owns live work');
    if(r.operation==='ready'){
      // ECS may be ACTIVATING and the launch host may not yet have persisted
      // attach. This read-only handshake must precede the insert-once claim.
      if(!['PROVISIONING','PENDING','ACTIVATING','RUNNING'].includes(task.lastStatus!))throw Error('adaptive task is not starting');
      const ready=!!b&&task.lastStatus==='RUNNING';
      if(ready)await ports.inbox.guard({dispatch:effect.canonical,snapshot,taskId:auth.taskId,...bounds},signal);
      return {schemaVersion:'14B.adaptive-readiness-response.1' as const,ready,dispatchHash:r.dispatchHash,deadline:d.deadline};
    }
    if(!b||task.lastStatus!=='RUNNING')throw Error('adaptive task is not ready');
    const binding={dispatch:effect.canonical,snapshot,taskId:auth.taskId,...bounds};
    const schemaVersion='14B.adaptive-gateway-response.1' as const;
    if(r.operation==='bootstrap')return {schemaVersion,bootstrap:await ports.inbox.claim(binding,signal)};
    if(r.operation==='progress'){
      const report=validateAdaptiveProgress(r.canonical!,binding.dispatch,binding.taskId);
      if(report.Progress.Telemetry.Final!==(r.result!==undefined))throw Error('adaptive final progress requires an exact result locator');
      const locator=r.result===undefined?undefined:bindAdaptiveResultLocator(d,r.result);
      return {schemaVersion,acknowledgedHash:await ports.inbox.append(binding,r.canonical!,signal,locator)};
    }
    await ports.inbox.guard(binding,signal);return {schemaVersion,dispatchHash:r.dispatchHash,deadline:d.deadline};
  };
}
