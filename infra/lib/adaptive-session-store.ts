import {GetCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveProcessor} from './adaptive-controller-process.js';

type Writes = NonNullable<TransactWriteCommandInput['TransactItems']>;
const digest = (s: string) => contentHash(Buffer.from(s));
const id = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s) && !/[\r\n]/.test(s);
const hash = (s: unknown): s is string => typeof s === 'string' && /^sha256:[a-f0-9]{64}$/.test(s) && s.length === 71;
const integer = (n: unknown, max=Number.MAX_SAFE_INTEGER): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= max;
interface Summary {id: string; revision: number; active: number; starts: number; maxStarts: number;
  maxWorkers: number; deadline: number; budget: number; perStart: number; reserve: number}
export interface AdaptiveStoredSession {canonical: string; digest: string; initialDigest: string; summary: Summary}
export interface AdaptiveEffect {canonical: string; digest: string; createdAt: number}
function summary(s: any): Summary {
  const c=s?.Campaign,p=c?.Boundary?.Plan;
  if(!['14B.adaptive-session.1','14B.adaptive-session.2'].includes(s?.SchemaVersion)||!id(p?.CampaignId)||!integer(s.Revision,256)||
    !Array.isArray(c.Starts)||!integer(p.MaximumTotalStarts,16)||!integer(p.MaximumConcurrentWorkers,2)||
    !integer(p.DeadlineUnixSeconds)||!integer(c.MaximumReservedMicroUsd,1000000)||!integer(c.PerStartReserveMicroUsd,1000000))
    throw Error('invalid adaptive session response');
  return {id:p.CampaignId,revision:s.Revision,active:c.Starts.filter((t:any)=>!t.TaskStopped).length,
    starts:c.Starts.length,maxStarts:p.MaximumTotalStarts,maxWorkers:p.MaximumConcurrentWorkers,deadline:p.DeadlineUnixSeconds,
    budget:c.MaximumReservedMicroUsd,perStart:c.PerStartReserveMicroUsd,reserve:c.Starts.reduce((v:number,t:any)=>v+t.ReservedMicroUsd,0)};
}

/** Durable CAS of the ACTUAL C# reducer, not a second controller implementation.
 * No grant writer, monthly debit, ECS dispatch or public handler exists here.
 * Admission requires a separately funded immutable grant, and uses shared legacy
 * global capacity. The trusted observer must verify command telemetry/results/task
 * evidence before calling; a queue sender is never allowed to call apply directly.
 * No SDK write retries, no blind retry on uncertain commit, no refund inference.
 */
export class AdaptiveSessionStore {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string,
    private readonly process: AdaptiveProcessor, private readonly grantHash: string,
    private readonly clock = () => Math.floor(Date.now()/1000)) {
    if(!hash(grantHash)||!table)throw Error('invalid adaptive session store');
  }
  private key(campaign: string, sk='SESSION') {if(!id(campaign))throw Error('invalid adaptive campaign');return {pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk};}
  private async get(key: {pk:string;sk:string}, signal:AbortSignal) {
    return (await this.client.send(new GetCommand({TableName:this.table,Key:key,ConsistentRead:true}),{abortSignal:signal})).Item;
  }
  private async write(writes: Writes, signal:AbortSignal) {
    if(await this.client.config.maxAttempts()!==1)throw Error('adaptive writes require retries disabled');
    await this.client.send(new TransactWriteCommand({TransactItems:writes}),{abortSignal:signal});
  }
  private grant(s:Summary, initialDigest:string, admission:boolean, now:number): Writes[number] {
    return {ConditionCheck:{TableName:this.table,Key:this.key(s.id,'GRANT'),
      ConditionExpression:'grant_hash = :hash AND initial_session_hash = :initial AND funded = :yes AND maximum_micro_usd = :budget AND per_start_micro_usd = :per AND maximum_starts = :starts AND maximum_workers = :workers AND deadline = :deadline'+
        (admission?' AND cancelled = :no AND deadline > :now':''),
      ExpressionAttributeValues:{':hash':this.grantHash,':initial':initialDigest,':yes':true,':budget':s.budget,':per':s.perStart,
        ':starts':s.maxStarts,':workers':s.maxWorkers,':deadline':s.deadline,...(admission?{':no':false,':now':now}:{})}}};
  }
  async create(request:string, signal:AbortSignal):Promise<AdaptiveStoredSession> {
    const input=JSON.parse(request);if(input.Action!=='create')throw Error('initial create request required');
    const result=JSON.parse(await this.process(request,signal)),s=summary(result.State);
    if(s.revision!==0||s.active!==0||s.starts!==0||result.NewReservation!==null||result.Replayed!==false)throw Error('invalid fresh controller state');
    const canonical=JSON.stringify(result.State),sha=digest(canonical),now=this.clock();
    if(!integer(now)||now>=s.deadline||Buffer.byteLength(canonical)>262144)throw Error('adaptive grant expired or oversized');
    await this.write([this.grant(s,sha,true,now),{Put:{TableName:this.table,Item:{...this.key(s.id),version:'14B.adaptive-store.1',canonical,digest:sha,initial_digest:sha,revision:0,grant_hash:this.grantHash},ConditionExpression:'attribute_not_exists(pk)'}}],signal);
    return {canonical,digest:sha,initialDigest:sha,summary:s};
  }
  async inspect(campaign:string,signal:AbortSignal):Promise<AdaptiveStoredSession> {
    const row=await this.get(this.key(campaign),signal);
    if(!row||row.version!=='14B.adaptive-store.1'||row.grant_hash!==this.grantHash||typeof row.canonical!=='string'||
      Buffer.byteLength(row.canonical)>262144||digest(row.canonical)!==row.digest||!hash(row.initial_digest))throw Error('adaptive session missing/corrupt');
    const result=JSON.parse(await this.process(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'inspect',State:JSON.parse(row.canonical)}),signal));
    const s=summary(result.State);
    if(s.id!==campaign||s.revision!==row.revision||JSON.stringify(result.State)!==row.canonical)throw Error('adaptive session identity changed');
    return {canonical:row.canonical,digest:row.digest,initialDigest:row.initial_digest,summary:s};
  }
  async apply(campaign:string,command:Record<string,unknown>,signal:AbortSignal) {
    command=structuredClone(command);
    const before=await this.inspect(campaign,signal),now=this.clock();
    const prior=JSON.parse(before.canonical);
    // Exact historical command replay is allowed; new commands use the trusted host clock.
    const replay=prior.Requests.some((r:any)=>r.RequestId===command.RequestId);
    if(!integer(now)||(!replay&&(!integer(command.NowUnixSeconds)||command.NowUnixSeconds>now||now-command.NowUnixSeconds>30)))throw Error('adaptive command clock is not current');
    const result=JSON.parse(await this.process(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:prior,Command:command}),signal));
    const after=summary(result.State),canonical=JSON.stringify(result.State),sha=digest(canonical);
    if(result.Replayed){if(canonical!==before.canonical||result.NewReservation!==null)throw Error('invalid adaptive replay');return {replayed:true,reservation:null,state:before};}
    if(after.id!==campaign||after.revision!==before.summary.revision+1||Buffer.byteLength(canonical)>262144)throw Error('invalid adaptive transition');
    const delta=after.active-before.summary.active;
    if(![-1,0,1].includes(delta)|| (delta===1&&command.Operation!=='reserve') || (delta===-1&&command.Operation!=='stopped'))throw Error('unexpected capacity mutation');
    const admission=['reserve','metrics','observe','activate'].includes(String(command.Operation));
    const writes:Writes=[];
    if(delta!==0){
      const key={pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},global=await this.get(key,signal),active=global?.active??0;
      if((global&&!Object.hasOwn(global,'active'))||!integer(active,2)||!integer(active+delta,2))throw Error('global adaptive capacity limit');
      writes.push({Update:{TableName:this.table,Key:key,UpdateExpression:'ADD active :delta',ConditionExpression:global?'active = :old':'attribute_not_exists(pk)',ExpressionAttributeValues:{':delta':delta,...(global?{':old':active}:{})}}});
    }
    writes.push({Put:{TableName:this.table,Item:{...this.key(campaign),version:'14B.adaptive-store.1',canonical,digest:sha,initial_digest:before.initialDigest,revision:after.revision,grant_hash:this.grantHash},
      ConditionExpression:'revision = :revision AND digest = :digest AND grant_hash = :grant AND initial_digest = :initial',ExpressionAttributeValues:{':revision':before.summary.revision,':digest':before.digest,':grant':this.grantHash,':initial':before.initialDigest}}});
    // Expensive validation/reads may consume time; do not dispatch from a stale admission decision.
    const commitNow=this.clock();
    if(!integer(commitNow)||commitNow<now||commitNow-now>30||(admission&&commitNow>=after.deadline))throw Error('adaptive admission snapshot expired; rebuild command');
    writes.push(this.grant(after,before.initialDigest,admission,commitNow));
    if(delta===1)writes.push({ConditionCheck:{TableName:this.table,Key:{pk:'WATCHDOG',sk:'HEALTH'},ConditionExpression:'last_success >= :fresh AND last_success <= :now',ExpressionAttributeValues:{':fresh':commitNow-90,':now':commitNow}}});
    await this.write(writes,signal);
    return {replayed:false,reservation:result.NewReservation,state:{canonical,digest:sha,initialDigest:before.initialDigest,summary:after}};
  }

  /** Insert-only network-effect intent. A conflict/lost reply never grants a send.
   * Scope-specific request validation belongs to adaptive-task-lifecycle.ts. */
  async claimEffect(campaign:string, expectedDigest:string, kind:'DISPATCH'|'STOP', token:string,
    canonical:string, signal:AbortSignal):Promise<AdaptiveEffect> {
    if(!id(token)||!['DISPATCH','STOP'].includes(kind)||typeof canonical!=='string'||Buffer.byteLength(canonical)>16384||
      JSON.stringify(JSON.parse(canonical))!==canonical)throw Error('invalid adaptive effect');
    const snapshot=await this.inspect(campaign,signal),state=JSON.parse(snapshot.canonical),now=this.clock();
    if(snapshot.digest!==expectedDigest||!integer(now)||now<state.LastObservedUnixSeconds)throw Error('adaptive effect snapshot changed');
    const ticket=state.Campaign.Starts.find((t:any)=>t.Token===token),binding=state.Tasks.find((t:any)=>t.Token===token);
    if(!ticket||ticket.TaskStopped)throw Error('adaptive effect has no active reservation');
    if(kind==='DISPATCH'&&(binding||ticket.Outcome!==0||state.Cancelled||state.Campaign.Boundary.Stopped||
      state.Campaign.Boundary.Pending!==null||ticket.PlanHash!==digest(JSON.stringify(state.Campaign.Boundary.Plan))||
      now>=snapshot.summary.deadline))throw Error('adaptive dispatch admission closed');
    if(kind==='STOP'&&!binding)throw Error('stop requires an attached task');
    const dispatch=kind==='DISPATCH'?JSON.parse(canonical):undefined;
    if(dispatch&&(dispatch.schemaVersion!=='14B.adaptive-dispatch.1'||dispatch.campaign!==campaign||dispatch.token!==token||
      dispatch.fence!==ticket.Fence||dispatch.planHash!==ticket.PlanHash||!dispatch.runtime||
      !integer(dispatch.runtime.taskSeconds,600)||dispatch.runtime.taskSeconds<1||!integer(dispatch.deadline)||
      dispatch.deadline<=now||dispatch.deadline>Math.min(snapshot.summary.deadline,now+dispatch.runtime.taskSeconds)))throw Error('unbound dispatch effect');
    const sha=digest(canonical);
    const grant=this.grant(snapshot.summary,snapshot.initialDigest,kind==='DISPATCH',now);
    if(dispatch){grant.ConditionCheck!.ConditionExpression+=' AND adaptive_launch_enabled = :yes AND runtime_hash = :runtime AND maximum_task_seconds = :seconds';
      Object.assign(grant.ConditionCheck!.ExpressionAttributeValues!,{':runtime':digest(JSON.stringify(dispatch.runtime)),':seconds':dispatch.runtime.taskSeconds});}
    const writes:Writes=[grant,
      {ConditionCheck:{TableName:this.table,Key:this.key(campaign),ConditionExpression:'digest = :d AND grant_hash = :g',ExpressionAttributeValues:{':d':snapshot.digest,':g':this.grantHash}}},
      {Put:{TableName:this.table,Item:{...this.key(campaign,`${kind}#${token}`),version:'14B.adaptive-effect.1',canonical,digest:sha,created_at:now,grant_hash:this.grantHash},ConditionExpression:'attribute_not_exists(pk)'}}];
    if(kind==='DISPATCH')writes.push({ConditionCheck:{TableName:this.table,Key:{pk:'WATCHDOG',sk:'HEALTH'},
      ConditionExpression:'last_success >= :fresh AND last_success <= :now AND adaptive_last_success >= :fresh AND adaptive_last_success <= :now AND adaptive_version = :version',
      ExpressionAttributeValues:{':fresh':now-90,':now':now,':version':'14B.adaptive-watchdog.1'}}});
    await this.write(writes,signal);
    return {canonical,digest:sha,createdAt:now};
  }

  async inspectEffect(campaign:string, kind:'DISPATCH'|'STOP', token:string, signal:AbortSignal):Promise<AdaptiveEffect|null> {
    if(!id(token)||!['DISPATCH','STOP'].includes(kind))throw Error('invalid adaptive effect identity');
    const row=await this.get(this.key(campaign,`${kind}#${token}`),signal);
    if(!row)return null;
    if(row.version!=='14B.adaptive-effect.1'||row.grant_hash!==this.grantHash||typeof row.canonical!=='string'||
      Buffer.byteLength(row.canonical)>16384||digest(row.canonical)!==row.digest||!integer(row.created_at)||
      JSON.stringify(JSON.parse(row.canonical))!==row.canonical)throw Error('adaptive effect missing/corrupt');
    return {canonical:row.canonical,digest:row.digest,createdAt:row.created_at};
  }

  async fundingStatus(campaign:string,signal:AbortSignal) {
    const s=await this.inspect(campaign,signal),g=await this.get(this.key(campaign,'GRANT'),signal);
    if(!g||g.grant_hash!==this.grantHash||g.initial_session_hash!==s.initialDigest||typeof g.funded!=='boolean'||typeof g.cancelled!=='boolean'||
      g.maximum_micro_usd!==s.summary.budget||g.per_start_micro_usd!==s.summary.perStart||g.maximum_starts!==s.summary.maxStarts||
      g.maximum_workers!==s.summary.maxWorkers||g.deadline!==s.summary.deadline)throw Error('adaptive funding record corrupt');
    return {funded:g.funded as boolean,cancelled:g.cancelled as boolean,deadline:g.deadline as number,
      launchEnabled:g.adaptive_launch_enabled===true,runtimeHash:hash(g.runtime_hash)?g.runtime_hash as string:null};
  }
}
