import {DescribeTaskDefinitionCommand, DescribeTasksCommand, ListTasksCommand, RunTaskCommand, StopTaskCommand,
  type ECSClient, type Task} from '@aws-sdk/client-ecs';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveSessionStore, AdaptiveStoredSession} from './adaptive-session-store.js';

const hash=(v:unknown):v is string=>typeof v==='string'&&/^sha256:[a-f0-9]{64}$/.test(v)&&v.length===71;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v)&&!/[\r\n]/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)&&v.length===36;
const integer=(n:unknown,min:number,max:number):n is number=>Number.isSafeInteger(n)&&(n as number)>=min&&(n as number)<=max;
const digest=(o:unknown)=>contentHash(Buffer.from(JSON.stringify(o)));
function exact(o:any,keys:string[]) {
  if(!o||Array.isArray(o)||typeof o!=='object'||Object.keys(o).sort().join(',')!==keys.sort().join(','))throw Error('unexpected adaptive task fields');
}

export interface AdaptiveTaskRuntime {
  cluster:string; taskDefinition:string; imageDigest:string; codeRevision:string; workerDllSha256:string;
  taskRole:string; executionRole:string; subnetIds:string[]; securityGroupId:string;
  bucket:string; taskSeconds:number; stopGraceSeconds:number;
}
export interface AdaptiveInput {key:string; version:string; sha256:string; bytes:number}
export interface AdaptiveTaskDispatch {
  schemaVersion:'14B.adaptive-dispatch.1'; campaign:string; token:string; fence:number; planHash:string;
  epochId:string; experimentId:string; configurationHash:string; executionProfileHash:string;
  partition:number; logicalPartitions:number; runtime:AdaptiveTaskRuntime; input:AdaptiveInput; deadline:number;
}
type SessionPort=Pick<AdaptiveSessionStore,'inspect'|'apply'|'claimEffect'|'inspectEffect'|'fundingStatus'>;

export function validateAdaptiveRuntime(value:AdaptiveTaskRuntime):AdaptiveTaskRuntime {
  const r=structuredClone(value);
  exact(r,['cluster','taskDefinition','imageDigest','codeRevision','workerDllSha256','taskRole','executionRole','subnetIds','securityGroupId','bucket','taskSeconds','stopGraceSeconds']);
  const match=/^arn:aws:ecs:us-east-1:([0-9]{12}):cluster\/adaptive-rho-dev-execution$/.exec(r.cluster);
  if(!match||/[\r\n]/.test(r.cluster))throw Error('invalid adaptive cluster');
  const account=match[1];
  if(!new RegExp(`^arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:[1-9][0-9]*$`).test(r.taskDefinition)||/[\r\n]/.test(r.taskDefinition)||
    r.taskRole!==`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`||
    r.executionRole!==`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`||
    r.bucket!==`adaptive-rho-dev-artifacts-${account}-us-east-1`||!hash(r.imageDigest)||!hash(r.workerDllSha256)||
    typeof r.codeRevision!=='string'||!/^[a-f0-9]{40}$/.test(r.codeRevision)||r.codeRevision.length!==40||
    !Array.isArray(r.subnetIds)||r.subnetIds.length<1||r.subnetIds.length>2||new Set(r.subnetIds).size!==r.subnetIds.length||
    r.subnetIds.some(s=>typeof s!=='string'||!/^subnet-[a-f0-9]{8,17}$/.test(s)||/[\r\n]/.test(s))||
    typeof r.securityGroupId!=='string'||!/^sg-[a-f0-9]{8,17}$/.test(r.securityGroupId)||/[\r\n]/.test(r.securityGroupId)||
    !integer(r.taskSeconds,1,600)||!integer(r.stopGraceSeconds,1,120))throw Error('unreviewed adaptive runtime');
  return r;
}

export function parseAdaptiveDispatch(canonical:string):AdaptiveTaskDispatch {
  if(typeof canonical!=='string'||Buffer.byteLength(canonical)>16384)throw Error('oversized adaptive dispatch');
  const d=JSON.parse(canonical) as AdaptiveTaskDispatch;
  exact(d,['schemaVersion','campaign','token','fence','planHash','epochId','experimentId','configurationHash','executionProfileHash','partition','logicalPartitions','runtime','input','deadline']);
  validateAdaptiveRuntime(d.runtime);exact(d.input,['key','version','sha256','bytes']);
  if(d.schemaVersion!=='14B.adaptive-dispatch.1'||!id(d.campaign)||!uuid(d.token)||!integer(d.fence,1,16)||
    !id(d.epochId)||!id(d.experimentId)||[d.planHash,d.configurationHash,d.executionProfileHash,d.input.sha256].some(v=>!hash(v))||
    !integer(d.logicalPartitions,1,2)||!integer(d.partition,0,d.logicalPartitions-1)||!integer(d.deadline,1,Number.MAX_SAFE_INTEGER)||
    !integer(d.input.bytes,1,12*1024*1024)||d.input.key!==`adaptive/${d.campaign}/${d.epochId}/inputs/${d.input.sha256.slice(7)}.json`||
    typeof d.input.version!=='string'||d.input.version.length<1||d.input.version.length>1024||d.input.version==='null'||/[\r\n]/.test(d.input.version)||
    JSON.stringify(d)!==canonical)throw Error('invalid adaptive dispatch identity');
  return d;
}

function bound(snapshot:AdaptiveStoredSession,d:AdaptiveTaskDispatch) {
  const s=JSON.parse(snapshot.canonical),p=s.Campaign.Boundary.Plan;
  const ticket=s.Campaign.Starts.find((t:any)=>t.Token===d.token);
  if(s.SchemaVersion!=='14B.adaptive-session.2'||p.CampaignId!==d.campaign||!ticket||ticket.Fence!==d.fence||
    ticket.PlanHash!==d.planHash||ticket.EpochId!==d.epochId||ticket.Partition!==d.partition||p.LogicalPartitions!==d.logicalPartitions||
    d.deadline>p.DeadlineUnixSeconds)throw Error('dispatch does not match durable reservation');
  if(ticket.EpochId===p.Parameters.EpochId&&(digest(p)!==d.planHash||p.Parameters.ExperimentId!==d.experimentId||
    p.Parameters.ConfigurationHash!==d.configurationHash||p.Parameters.ExecutionProfileHash!==d.executionProfileHash))throw Error('adaptive profile changed');
  return {s,p,ticket,binding:s.Tasks.find((t:any)=>t.Token===d.token)};
}
function command(snapshot:AdaptiveStoredSession,operation:string,now:number,fields:Record<string,unknown>) {
  const state=JSON.parse(snapshot.canonical);
  return {RequestId:`ecs-${operation}-${snapshot.summary.revision}`,ExpectedRevision:snapshot.summary.revision,Operation:operation,
    ExpectedPlanHash:digest(state.Campaign.Boundary.Plan),NowUnixSeconds:now,...fields};
}
function taskArn(d:AdaptiveTaskDispatch,arn:unknown):arn is string {
  return typeof arn==='string'&&arn.startsWith(d.runtime.cluster.replace(':cluster/',':task/')+'/')&&/\/[a-f0-9]{32}$/.test(arn)&&!/[\r\n]/.test(arn);
}
function tags(d:AdaptiveTaskDispatch) {return {AdaptiveCampaignId:d.campaign,AdaptiveAttemptId:d.token,AdaptivePlanHash:d.planHash,
  AdaptiveDispatchHash:digest(d),AdaptiveEpochId:d.epochId,AdaptiveConfigurationHash:d.configurationHash};}

/** Complete matching identity is required even during lost-response recovery. */
export function validateAdaptiveTask(d:AdaptiveTaskDispatch,t:Task,now:number) {
  const expected=tags(d),actual:Record<string,string>={};
  for(const tag of t.tags??[]){if(!tag.key||typeof tag.value!=='string'||Object.hasOwn(actual,tag.key))throw Error('ambiguous adaptive task tags');actual[tag.key]=tag.value;}
  if(!taskArn(d,t.taskArn)||t.clusterArn!==d.runtime.cluster||t.taskDefinitionArn!==d.runtime.taskDefinition||t.startedBy!==d.token||
    Object.entries(expected).some(([k,v])=>actual[k]!==v)||t.cpu!=='1024'||t.memory!=='2048'||
    t.launchType!=='FARGATE'||!['PROVISIONING','PENDING','ACTIVATING','RUNNING','DEACTIVATING','STOPPING','DEPROVISIONING','STOPPED'].includes(t.lastStatus??''))
    throw Error('adaptive ECS task provenance mismatch');
  const created=t.createdAt?.getTime();if(!Number.isFinite(created)||created!<0||created!>now*1000)throw Error('invalid adaptive ECS creation time');
  if(t.lastStatus==='RUNNING'||t.lastStatus==='STOPPED'){
    const c=t.containers?.[0];
    const neverStarted=t.lastStatus==='STOPPED'&&t.stopCode==='TaskFailedToStart'&&t.startedAt===undefined;
    if(neverStarted){
      if(!t.stoppedAt||!Number.isFinite(t.stoppedAt.getTime())||t.stoppedAt.getTime()<created!||t.stoppedAt.getTime()>now*1000||
        (t.containers??[]).some(c=>c.name!=='worker'||c.exitCode!==undefined||(c.imageDigest!==undefined&&c.imageDigest!==d.runtime.imageDigest))||
        (t.containers?.length??0)>1)throw Error('invalid failed-to-start evidence');
    }else{
      if(t.containers?.length!==1||c?.name!=='worker'||c.imageDigest!==d.runtime.imageDigest)throw Error('adaptive container image mismatch');
      if(t.lastStatus==='STOPPED'&&(!integer(c.exitCode,0,255)||c.lastStatus!=='STOPPED'))throw Error('incomplete adaptive STOPPED evidence');
    }
  }
  return t;
}

/** Opt-in SDK host. Not wired into deployed workflows and never retries a send. */
export class AdaptiveTaskLifecycle {
  constructor(private readonly ecs:ECSClient,private readonly sessions:SessionPort,
    private readonly runtime:AdaptiveTaskRuntime,private readonly clock=()=>Math.floor(Date.now()/1000)) {
    this.runtime=validateAdaptiveRuntime(runtime);
  }
  private async sdk(){if(await this.ecs.config.region()!=='us-east-1'||await this.ecs.config.maxAttempts()!==1)throw Error('adaptive ECS requires regional retries-disabled SDK');}
  private async binding(campaign:string,token:string,signal:AbortSignal) {
    const effect=await this.sessions.inspectEffect(campaign,'DISPATCH',token,signal);
    if(!effect)throw Error('adaptive dispatch intent absent');
    const d=parseAdaptiveDispatch(effect.canonical);
    if(d.campaign!==campaign||d.token!==token||JSON.stringify(d.runtime)!==JSON.stringify(this.runtime))throw Error('foreign adaptive dispatch');
    const snapshot=await this.sessions.inspect(campaign,signal);
    return {effect,d,snapshot,...bound(snapshot,d)};
  }
  async launch(campaign:string,token:string,input:AdaptiveInput,signal:AbortSignal) {
    await this.sdk();signal.throwIfAborted();
    const before=await this.sessions.inspect(campaign,signal),s=JSON.parse(before.canonical),p=s.Campaign.Boundary.Plan;
    const ticket=s.Campaign.Starts.find((t:any)=>t.Token===token),now=this.clock();
    if(!integer(now,0,Number.MAX_SAFE_INTEGER)||!ticket)throw Error('invalid launch reservation');
    const d:AdaptiveTaskDispatch={schemaVersion:'14B.adaptive-dispatch.1',campaign,token,fence:ticket.Fence,planHash:ticket.PlanHash,
      epochId:p.Parameters.EpochId,experimentId:p.Parameters.ExperimentId,configurationHash:p.Parameters.ConfigurationHash,
      executionProfileHash:p.Parameters.ExecutionProfileHash,partition:ticket.Partition,logicalPartitions:p.LogicalPartitions,
      runtime:structuredClone(this.runtime),input:structuredClone(input),deadline:Math.min(p.DeadlineUnixSeconds,now+this.runtime.taskSeconds)};
    parseAdaptiveDispatch(JSON.stringify(d));bound(before,d);
    const definition=(await this.ecs.send(new DescribeTaskDefinitionCommand({taskDefinition:this.runtime.taskDefinition}),{abortSignal:signal})).taskDefinition;
    const c=definition?.containerDefinitions?.[0],account=this.runtime.cluster.split(':')[4];
    if(!definition||definition.taskDefinitionArn!==this.runtime.taskDefinition||definition.status!=='ACTIVE'||definition.cpu!=='1024'||definition.memory!=='2048'||
      definition.networkMode!=='awsvpc'||definition.taskRoleArn!==this.runtime.taskRole||definition.executionRoleArn!==this.runtime.executionRole||
      definition.runtimePlatform?.cpuArchitecture!=='X86_64'||definition.runtimePlatform?.operatingSystemFamily!=='LINUX'||
      definition.containerDefinitions?.length!==1||c?.name!=='worker'||c.essential!==true||
      c.image!==`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${this.runtime.imageDigest}`)throw Error('adaptive task definition differs from pinned runtime');
    const intent=await this.sessions.claimEffect(campaign,before.digest,'DISPATCH',token,JSON.stringify(d),signal);
    // A slow read/write cannot turn a stale successful intent into a later send.
    const check=await this.sessions.inspect(campaign,signal),funding=await this.sessions.fundingStatus(campaign,signal),sendNow=this.clock();
    if(check.digest!==before.digest||funding.cancelled||!funding.funded||!funding.launchEnabled||funding.runtimeHash!==digest(this.runtime)||
      sendNow<intent.createdAt||sendNow-intent.createdAt>5||sendNow>=d.deadline)throw Error('adaptive dispatch became stale; reconcile, do not resend');
    const response=await this.ecs.send(new RunTaskCommand({cluster:this.runtime.cluster,taskDefinition:this.runtime.taskDefinition,
      clientToken:token,startedBy:token,count:1,launchType:'FARGATE',
      networkConfiguration:{awsvpcConfiguration:{subnets:this.runtime.subnetIds,securityGroups:[this.runtime.securityGroupId],assignPublicIp:'ENABLED'}},
      tags:Object.entries(tags(d)).map(([key,value])=>({key,value})),overrides:{containerOverrides:[{name:'worker',environment:[
        {name:'ADAPTIVE_RHO_ADAPTIVE_CAMPAIGN',value:campaign},{name:'ADAPTIVE_RHO_ADAPTIVE_ATTEMPT',value:token},
        {name:'ADAPTIVE_RHO_ADAPTIVE_DISPATCH_HASH',value:intent.digest}]}]}}),{abortSignal:signal});
    if(response.failures?.length||response.tasks?.length!==1||!taskArn(d,response.tasks[0].taskArn))throw Error('adaptive launch response uncertain');
    // RunTask response is not enough: attach only after a fresh full DescribeTasks.
    return this.reconcile(campaign,token,response.tasks[0].taskArn,signal);
  }
  async discover(campaign:string,token:string,signal:AbortSignal) {
    await this.sdk();const {d}=await this.binding(campaign,token,signal);
    const arns=new Set<string>(),pages=new Set<string>();let nextToken:string|undefined;
    do {
      const r=await this.ecs.send(new ListTasksCommand({cluster:d.runtime.cluster,startedBy:token,nextToken}),{abortSignal:signal});
      for(const arn of r.taskArns??[]){if(!taskArn(d,arn))throw Error('foreign adaptive discovery result');arns.add(arn);}
      nextToken=r.nextToken;if(nextToken){if(pages.has(nextToken)||pages.size>=4)throw Error('unbounded adaptive discovery');pages.add(nextToken);}
    }while(nextToken);
    // Absence is not proof that a delayed task will never appear. No resend/refund.
    if(arns.size!==1)throw Error('adaptive dispatch unresolved or duplicated');
    return this.reconcile(campaign,token,[...arns][0],signal);
  }
  async reconcile(campaign:string,token:string,arn:string,signal:AbortSignal) {
    await this.sdk();const b=await this.binding(campaign,token,signal),now=this.clock();
    if(!integer(now,0,Number.MAX_SAFE_INTEGER)||now<b.effect.createdAt||!taskArn(b.d,arn)||(b.binding&&b.binding.TaskId!==arn))throw Error('adaptive attachment mismatch');
    const response=await this.ecs.send(new DescribeTasksCommand({cluster:this.runtime.cluster,tasks:[arn],include:['TAGS']}),{abortSignal:signal});
    if(response.failures?.length||response.tasks?.length!==1||response.tasks[0].taskArn!==arn)throw Error('adaptive task observation incomplete');
    const task=validateAdaptiveTask(b.d,response.tasks[0],now);
    if(task.createdAt!.getTime()<b.effect.createdAt*1000)throw Error('task predates adaptive dispatch intent');
    let snapshot=b.snapshot;
    if(!b.binding){snapshot=(await this.sessions.apply(campaign,command(snapshot,'attach',now,{Token:token,Fence:b.d.fence,TaskId:arn}),signal)).state;}
    if(task.lastStatus==='STOPPED'){
      if(!b.ticket.TaskStopped)await this.sessions.apply(campaign,command(snapshot,'stopped',now,{Token:token,Fence:b.d.fence,TaskId:arn,
        ...(task.stopCode==='TaskFailedToStart'&&task.startedAt===undefined?{StopCode:'TaskFailedToStart'}:{ExitCode:task.containers![0].exitCode})}),signal);
      return 'STOPPED' as const;
    }
    if(b.ticket.TaskStopped)throw Error('released adaptive task is still active');
    const state=JSON.parse(snapshot.canonical),funding=await this.sessions.fundingStatus(campaign,signal);
    const expired=now>=b.d.deadline||now>=b.p.DeadlineUnixSeconds||now*1000-task.createdAt!.getTime()>=this.runtime.taskSeconds*1000;
    if(state.Cancelled||state.Campaign.Boundary.Stopped||funding.cancelled||!funding.funded||expired){
      if(!state.Cancelled)snapshot=(await this.sessions.apply(campaign,command(snapshot,'cancel',now,{Reason:expired?'task-deadline':'funding-or-policy-stop'}),signal)).state;
      const prior=await this.sessions.inspectEffect(campaign,'STOP',token,signal);
      if(prior){
        if(now<prior.createdAt)throw Error('adaptive stop clock regressed');
        if(prior.canonical!==JSON.stringify({taskArn:arn,dispatchHash:b.effect.digest}))throw Error('conflicting adaptive stop intent');
        if(now-prior.createdAt>this.runtime.stopGraceSeconds)throw Error('adaptive stop grace exceeded; independent escalation required');
        return 'STOP_REQUESTED' as const;
      }
      await this.sessions.claimEffect(campaign,snapshot.digest,'STOP',token,JSON.stringify({taskArn:arn,dispatchHash:b.effect.digest}),signal);
      await this.ecs.send(new StopTaskCommand({cluster:this.runtime.cluster,task:arn,reason:'Adaptive Rho adaptive campaign stop'}),{abortSignal:signal});
      return 'STOP_REQUESTED' as const;
    }
    return 'ACTIVE' as const;
  }
}
