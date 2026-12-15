import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,PutCommand,ScanCommand,TransactWriteCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {DescribeTaskDefinitionCommand,DescribeTasksCommand,ECSClient,ListTasksCommand,RunTaskCommand,StopTaskCommand} from '@aws-sdk/client-ecs';
import {GetObjectCommand,HeadObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {contentHash} from './cloud-worker-contract.js';
import {AdaptiveRuntimeRegistry} from './adaptive-runtime-registry.js';
import {AdaptiveVersionedObjects} from './adaptive-versioned-objects.js';
import {validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';
import {authenticateAdaptiveWorker} from './adaptive-worker-auth.js';
import {parseAdaptiveGatewayScope,adaptiveLambdaCredentials,composeAdaptiveGateway} from './adaptive-gateway-host.js';
import {adaptiveControllerCredentials,composeAdaptiveController} from './adaptive-controller-host.js';
import {adaptiveWatchdogCredentials,adaptiveWatchdogHostTick} from './adaptive-watchdog-host.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {DurableAdmission,watchdogTick} from './durable-execution.js';
import {EpochResultStore} from './epoch-result-store.js';
import {reconcileEpochTask} from './epoch-watchdog.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {reconcileScientificInventoryTaskV2} from './scientific-watchdog-v2.js';
import {adaptiveBounded} from './adaptive-worker-http.js';
import {AdaptiveCollectionError} from './adaptive-result-discovery.js';

const table='adaptive-rho-dev-control-metadata',encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v)));
const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid registry host fields');};
const isHash=(v:unknown)=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const version=(v:unknown)=>typeof v==='string'&&/^[1-9][0-9]{0,8}$/.test(v)&&!/[\r\n]/.test(v);
export type AdaptiveRegistryRole='controller'|'gateway'|'watchdog';
type Loaded=Awaited<ReturnType<AdaptiveRuntimeRegistry['load']>>;
/** One approved adaptive campaign per deployed profile. Runtime-only lineage,
 * grant and version IDs are deliberately NOT baked into a container image. */
export interface AdaptiveRegistryProfile {
 schemaVersion:'14B.adaptive-registry-profile.1';parentCampaign:string;adaptiveCampaign:string;
 runtime:AdaptiveTaskRuntime;runtimeInventoryHash:string;validatorSourceHash:string;executionEnvironment:'aws'|'local-simulation';
 controller:{functionVersion:string;executionName:string};gateway:{roleId:string;functionVersion:string;urlDomain:string};watchdog:{functionVersion:string};
}
/** Deployment contains no future Lambda version numbers. The immutable funded
 * registry supplies ALL numeric versions after publication; the running host
 * must match its own registered version before any domain effect. */
export interface AdaptiveRegistryDeploymentProfile extends Omit<AdaptiveRegistryProfile,'schemaVersion'|'controller'|'gateway'|'watchdog'> {
 schemaVersion:'14B.adaptive-registry-deployment.2';
 controller:{executionName:string};gateway:{roleId:string;urlDomain:string};
}
type Deployment=AdaptiveRegistryProfile|AdaptiveRegistryDeploymentProfile;
const account=(p:Deployment)=>p.runtime.cluster.split(':')[4];
const arn=(p:AdaptiveRegistryProfile,role:AdaptiveRegistryRole)=>`arn:aws:lambda:us-east-1:${account(p)}:function:adaptive-rho-dev-adaptive-${role}:${role==='gateway'?'worker-ingress':p[role].functionVersion}`;
const execution=(p:Deployment)=>`arn:aws:states:us-east-1:${account(p)}:execution:adaptive-rho-dev-adaptive-controller:${p.controller.executionName}`;
function validateRegistryCore(p:Deployment){
 validateAdaptiveRuntime(p.runtime);
 if(typeof p.parentCampaign!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.parentCampaign)||/[\r\n]/.test(p.parentCampaign)||
  typeof p.adaptiveCampaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(p.adaptiveCampaign)||/[\r\n]/.test(p.adaptiveCampaign)||p.adaptiveCampaign===p.parentCampaign||
  typeof p.controller.executionName!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(p.controller.executionName)||/[\r\n]/.test(p.controller.executionName)||
  !isHash(p.runtimeInventoryHash)||!isHash(p.validatorSourceHash)||!['aws','local-simulation'].includes(p.executionEnvironment)||
  typeof p.gateway.roleId!=='string'||!/^AROA[A-Z0-9]{17}$/.test(p.gateway.roleId)||p.gateway.roleId.length!==21||
  typeof p.gateway.urlDomain!=='string'||!/^[a-z0-9]{1,64}\.lambda-url\.us-east-1\.on\.aws$/.test(p.gateway.urlDomain)||/[\r\n]/.test(p.gateway.urlDomain))
  throw Error('unbounded registry deployment profile');
}
export function parseAdaptiveRegistryProfile(raw:string,pin:string):AdaptiveRegistryProfile {
 if(typeof raw!=='string'||Buffer.byteLength(raw)>3500||!isHash(pin)||contentHash(Buffer.from(raw))!==pin)throw Error('registry deployment profile pin mismatch');
 const p=JSON.parse(raw) as AdaptiveRegistryProfile;
 exact(p,['schemaVersion','parentCampaign','adaptiveCampaign','runtime','runtimeInventoryHash','validatorSourceHash','executionEnvironment','controller','gateway','watchdog']);
 exact(p.controller,['functionVersion','executionName']);exact(p.gateway,['roleId','functionVersion','urlDomain']);exact(p.watchdog,['functionVersion']);
 validateRegistryCore(p);
 if(p.schemaVersion!=='14B.adaptive-registry-profile.1'||!version(p.controller.functionVersion)||!version(p.watchdog.functionVersion))throw Error('unbounded registry deployment profile');
 const gateway={schemaVersion:'14B.adaptive-gateway-scope.1',campaign:p.adaptiveCampaign,grantHash:'sha256:'+'0'.repeat(64),
  identity:{runtime:p.runtime,...p.gateway,functionAliasArn:arn(p,'gateway')},maximumSamples:2,progressIntervalMilliseconds:1000};
 parseAdaptiveGatewayScope(Buffer.from(encode(gateway)),hash(gateway));return p;
}
export function parseAdaptiveRegistryDeployment(raw:string,pin:string):Deployment {
 if(typeof raw!=='string'||Buffer.byteLength(raw)>3500||!isHash(pin)||contentHash(Buffer.from(raw))!==pin)throw Error('registry deployment profile pin mismatch');
 const p=JSON.parse(raw);
 if(p?.schemaVersion==='14B.adaptive-registry-profile.1')return parseAdaptiveRegistryProfile(raw,pin);
 exact(p,['schemaVersion','parentCampaign','adaptiveCampaign','runtime','runtimeInventoryHash','validatorSourceHash','executionEnvironment','controller','gateway']);
 exact(p.controller,['executionName']);exact(p.gateway,['roleId','urlDomain']);
 if(p.schemaVersion!=='14B.adaptive-registry-deployment.2'||encode(p)!==raw)throw Error('invalid registry deployment schema');
 validateRegistryCore(p);return p;
}
/** Strip only publication-time identities; all science/runtime/campaign pins stay. */
export function adaptiveRegistryDeployment(p:AdaptiveRegistryProfile):AdaptiveRegistryDeploymentProfile {
 p=parseAdaptiveRegistryProfile(encode(p),hash(p));
 const {watchdog:_w,...core}=p;
 return {...core,schemaVersion:'14B.adaptive-registry-deployment.2',controller:{executionName:p.controller.executionName},
  gateway:{roleId:p.gateway.roleId,urlDomain:p.gateway.urlDomain}};
}
/** Caller is the trusted RIC context, never an event field. Installed credentials
 * additionally match AWS_LAMBDA_FUNCTION_VERSION before clients are constructed. */
function registeredInvocationVersion(p:Deployment,role:AdaptiveRegistryRole,context:any){
 exact(context,role==='controller'?['invokedFunctionArn','functionVersion','awsRequestId']:['invokedFunctionArn','functionVersion']);
 const v=context.functionVersion;
 if(!version(v)||context.invokedFunctionArn!==`arn:aws:lambda:us-east-1:${account(p)}:function:adaptive-rho-dev-adaptive-${role}:${role==='gateway'?'worker-ingress':v}`||
  (p.schemaVersion==='14B.adaptive-registry-profile.1'&&v!==p[role].functionVersion))throw Error('unbound registered host identity');
 return v as string;
}
function registeredProfile(p:Deployment,r:Loaded):AdaptiveRegistryProfile {
 if(p.schemaVersion==='14B.adaptive-registry-profile.1')return p;
 const resolved={...p,schemaVersion:'14B.adaptive-registry-profile.1' as const,
  controller:{functionVersion:r.controller.functionVersion,executionName:p.controller.executionName},
  gateway:{roleId:p.gateway.roleId,functionVersion:r.gateway.identity.functionVersion,urlDomain:p.gateway.urlDomain},
  watchdog:{functionVersion:r.watchdog.functionVersion}};
 return parseAdaptiveRegistryProfile(encode(resolved),hash(resolved));
}
export function validateRegisteredAdaptiveBinding(p:AdaptiveRegistryProfile,r:Loaded){
 const b=r.binding,c=r.controller,g=r.gateway,w=r.watchdog;
 if(b.parentCampaign!==p.parentCampaign||b.adaptiveCampaign!==p.adaptiveCampaign||b.executionEnvironment!==p.executionEnvironment||
  b.runtimeHash!==hash(p.runtime)||b.runtimeInventoryHash!==p.runtimeInventoryHash||b.validatorSourceHash!==p.validatorSourceHash||
  encode(c.runtime)!==encode(p.runtime)||c.functionArn!==arn(p,'controller')||c.functionVersion!==p.controller.functionVersion||c.executionArn!==execution(p)||
  encode(g.identity)!==encode({runtime:p.runtime,...p.gateway,functionAliasArn:arn(p,'gateway')})||
  w.cluster!==p.runtime.cluster||w.functionArn!==arn(p,'watchdog')||w.functionVersion!==p.watchdog.functionVersion||
  w.campaigns.length!==1||w.campaigns[0].campaign!==p.adaptiveCampaign)throw Error('registered runtime exceeds deployment profile');
 return r;
}
/** Routing is by DEPLOYED parent, never caller-supplied S3 locator or ID. Full
 * Function URL IAM authentication precedes any registry read for the gateway. */
export function registeredAdaptiveDispatch(role:AdaptiveRegistryRole,profile:Deployment,registry:Pick<AdaptiveRuntimeRegistry,'load'|'loadOptional'>,
 effect:(loaded:Loaded|null,event:any,context:any,signal:AbortSignal)=>Promise<unknown>,clock=()=>Date.now()){
 profile=parseAdaptiveRegistryDeployment(encode(profile),hash(profile));
 return async(event:any,context:any,signal:AbortSignal)=>{
  signal.throwIfAborted();const invokedVersion=await registeredStage('REGISTERED_IDENTITY',()=>registeredInvocationVersion(profile,role,context));
  await registeredStage('REGISTERED_EVENT',()=>{
   if(role==='controller'){
    exact(event,['schemaVersion','executionArn','sequence']);
    if(event.schemaVersion!=='14B.adaptive-tick-request.1'||event.executionArn!==execution(profile)||!Number.isSafeInteger(event.sequence)||event.sequence<0||event.sequence>=128||
     typeof context.awsRequestId!=='string'||context.awsRequestId.length!==36||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(context.awsRequestId))throw Error('invalid registered controller event');
   }else if(role==='gateway'){
    const auth=authenticateAdaptiveWorker(event,context,{runtime:profile.runtime,...profile.gateway,functionVersion:invokedVersion,
     functionAliasArn:`arn:aws:lambda:us-east-1:${account(profile)}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`},clock());
    if(auth.request.campaign!==profile.adaptiveCampaign)throw Error('foreign registered gateway campaign');
   }else{exact(event,['schemaVersion']);if(event.schemaVersion!=='14B.adaptive-watchdog-request.1')throw Error('invalid registered watchdog event');}
  });
  const loaded=await registeredStage('REGISTERED_REGISTRY',()=>role==='watchdog'?registry.loadOptional(profile.parentCampaign,signal):registry.load(profile.parentCampaign,signal));
  if(loaded)await registeredStage('REGISTERED_BINDING',()=>{const bound=registeredProfile(profile,loaded);validateRegisteredAdaptiveBinding(bound,loaded);
   if(invokedVersion!==bound[role].functionVersion)throw Error('running host differs from registered version');});
  else if(role!=='watchdog')throw Error('registered runtime absent');
  signal.throwIfAborted();return effect(loaded,event,context,signal);
 };
}
export function boundedRegisteredClient<T extends {send:any;config:any}>(client:T,role:AdaptiveRegistryRole,service:'db'|'ecs'|'s3',signal:AbortSignal,budget:{remaining:number;denied:boolean}):T{
 type CommandConstructor=abstract new(...args:any[])=>unknown;
 const commands:readonly CommandConstructor[]={db:role==='watchdog'?[GetCommand,ScanCommand,PutCommand,UpdateCommand,TransactWriteCommand]:[GetCommand,TransactWriteCommand,...(role==='controller'?[PutCommand]:[])],
  ecs:role==='controller'?[DescribeTasksCommand,DescribeTaskDefinitionCommand,ListTasksCommand,RunTaskCommand,StopTaskCommand]:role==='watchdog'?[ListTasksCommand,DescribeTasksCommand,StopTaskCommand]:[DescribeTasksCommand],
  s3:role==='controller'?[GetObjectCommand,HeadObjectCommand,PutObjectCommand]:[GetObjectCommand]}[service];
 return new Proxy(client,{get(target,key){if(key!=='send')return Reflect.get(target,key);return async(command:any)=>{
  signal.throwIfAborted();if(budget.denied||budget.remaining<=0||!commands.some(type=>Object.getPrototypeOf(command)===type.prototype))throw Error('registered host SDK boundary refused');budget.remaining--;
  try{const result=await target.send(command,{abortSignal:signal});signal.throwIfAborted();return result;}catch(e){if(/AccessDenied|Unauthorized/.test((e as Error).name)){budget.denied=true;budget.remaining=0;}throw e;}
 };}});
}
/** Before adaptive registration, keep legacy/scientific watchdog service alive,
 * but DO NOT advertise adaptive readiness. Unknown active adaptive state refuses
 * health even when ECS omits it. Corrupt/denied registry must never enter here. */
export async function preRegistryWatchdogTick(db:DynamoDBDocumentClient,ecs:ECSClient,cluster:string,now:number,signal:AbortSignal){
 if(!Number.isSafeInteger(now)||now<0)throw Error('invalid pre-registry watchdog clock');
 const ledger=new DurableAdmission(db),epochs=new EpochResultStore(db,table),scientific=new ScientificCampaignStoreV2(db,table);
 ledger.recordHeartbeat=async(n:number)=>{if(n!==now)throw Error('pre-registry clock changed');await db.send(new UpdateCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},
  UpdateExpression:'SET last_success = :now REMOVE adaptive_last_success, adaptive_version, adaptive_scope_hash',
  ConditionExpression:'attribute_not_exists(last_success) OR last_success <= :now',ExpressionAttributeValues:{':now':now}}),{abortSignal:signal});};
 // Keep the independent legacy/scientific safety service live even when the
 // separately gated adaptive registry audit must fail closed. watchdogTick
 // processes the complete inventory before reporting per-task failures, so a
 // stopped scientific owner is durably released before an unrelated stale or
 // corrupt historical adaptive session can refuse adaptive readiness.
  const retainedTasks=new Map<string,{campaign:string;attempt:string;planHash:string;epoch:string}>();
  const taskFamily=cluster.replace(/:cluster\/[^/]+$/,':task-definition/adaptive-rho-dev-adaptive-execution:');
  let result;
  try{result=await watchdogTick(ecs,ledger,cluster,now,task=>reconcileEpochTask(ecs,ledger,epochs,cluster,task,now),
   (task,tags)=>reconcileScientificInventoryTaskV2(ecs,scientific,cluster,task,tags,now),
   async(arn,tags,task)=>{
    // ECS can list a prior campaign's stopped task after its durable release.
    // Defer only physical STOPPED observations to the separate session audit.
    const definition=task.taskDefinitionArn,stopped=task.stoppedAt?.getTime();
    const {AdaptiveCampaignId:campaign,AdaptiveAttemptId:attempt,AdaptivePlanHash:planHash,AdaptiveEpochId:epoch}=tags;
    if(task.lastStatus!=='STOPPED'||task.clusterArn!==cluster||!Number.isFinite(stopped)||
     !definition?.startsWith(taskFamily)||!version(definition.slice(taskFamily.length))||
     !campaign||!attempt||!isHash(planHash)||!epoch)throw Error('unresolved pre-registry adaptive task');
    retainedTasks.set(arn,{campaign,attempt,planHash,epoch});
    return 'STOPPED';
   });}
  catch{throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_SCIENTIFIC_RECONCILIATION');}
 let cursor:Record<string,any>|undefined;const seen=new Set<string>();let count=0;
  // Scan evaluates Limit items before applying the filter. The shared control
  // table currently contains more than 1,600 non-adaptive records, so the old
  // 16-page ceiling could reject a healthy table before the final page. Keep
  // the audit bounded below the watchdog client's 320-call budget while making
  // exhaustion an explicit fail-closed pagination result. The wider page is
  // sized for the frozen Chapter 4 series without additional requests or privileges.
  do{signal.throwIfAborted();if(++count>256)throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_PAGINATION');
   let page;
   try{page=await db.send(new ScanCommand({TableName:table,ConsistentRead:true,Limit:256,
    FilterExpression:'begins_with(pk, :prefix) AND sk = :session',ExpressionAttributeValues:{':prefix':'ADAPTIVE_CAMPAIGN#',':session':'SESSION'},ExclusiveStartKey:cursor}),{abortSignal:signal});}
   catch{throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_SCAN');}
  for(const row of page.Items??[]){
    if(row.version!=='14B.adaptive-store.1'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>300000||contentHash(Buffer.from(row.canonical))!==row.digest)throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_CORRUPT');
    let s:any;try{s=JSON.parse(row.canonical);}catch{throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_CORRUPT');}
    if(s.SchemaVersion!=='14B.adaptive-session.2'||row.pk!==`ADAPTIVE_CAMPAIGN#${s.Campaign?.Boundary?.Plan?.CampaignId}`||!Array.isArray(s.Campaign?.Starts)||s.Campaign.Starts.length>16)throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_CORRUPT');
    if(s.Campaign.Starts.some((t:any)=>t.TaskStopped!==true))throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_ACTIVE');
    for(const [arn,retained] of retainedTasks){
     if(retained.campaign!==s.Campaign.Boundary.Plan.CampaignId)continue;
     const owner=s.Campaign.Starts.find((t:any)=>t.Token===retained.attempt&&t.PlanHash===retained.planHash&&t.EpochId===retained.epoch);
     if(!owner||!Array.isArray(s.Tasks)||!s.Tasks.some((t:any)=>t.TaskId===arn&&t.Token===owner.Token&&t.Fence===owner.Fence))
      throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_CORRUPT');
     retainedTasks.delete(arn);
    }
  }
   cursor=page.LastEvaluatedKey;if(cursor){const k=encode(cursor);if(seen.has(k))throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_PAGINATION');seen.add(k);}
 }while(cursor);
 if(retainedTasks.size)throw new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_ADAPTIVE_CORRUPT');
 return {schemaVersion:'14B.pre-adaptive-watchdog-result.1',...result,adaptiveReady:false,healthyAt:now};
}
/** Trusted parent cancellation reaches the actual C# session; independent
 * watchdog then stops/reconciles owners. Lost CAS ACK propagates; next pass reads
 * durable state, not a second blind cancellation command. No money/refund. */
export async function propagateRegisteredParentStop(loaded:Loaded,parent:Pick<ScientificCampaignStoreV2,'inspect'>,
 sessions:Pick<AdaptiveSessionStore,'inspect'|'apply'>,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const b=loaded.binding,p=await parent.inspect(b.parentCampaign);
 if(p.registration.campaignId!==b.parentCampaign||p.registration.configurationHash!==b.configurationHash)throw Error('watchdog parent identity changed');
 if(!p.state.cancelled){if(p.digest!==b.parentDigest||p.revision!==b.parentRevision)throw Error('watchdog parent state changed');return;}
 const snapshot=await sessions.inspect(b.adaptiveCampaign,signal),s=JSON.parse(snapshot.canonical);
 if(snapshot.initialDigest!==b.initialSessionHash)throw Error('watchdog cancelled child identity differs');
 if(s.Cancelled)return;
 await sessions.apply(b.adaptiveCampaign,{RequestId:'parent-cancel-'+s.Revision,ExpectedRevision:s.Revision,Operation:'cancel',
  ExpectedPlanHash:hash(s.Campaign.Boundary.Plan),NowUnixSeconds:clock(),Reason:'parent-scientific-cancellation'},signal);
}
export type AdaptiveRegisteredHostFailureCode=
 'REGISTERED_PROFILE'|'REGISTERED_RUNTIME'|'REGISTERED_DISPATCH'|'REGISTERED_IDENTITY'|'REGISTERED_EVENT'|'REGISTERED_REGISTRY'|'REGISTERED_BINDING'|
 'WATCHDOG_PRE_REGISTRY'|'WATCHDOG_PRE_SCIENTIFIC_RECONCILIATION'|'WATCHDOG_PRE_ADAPTIVE_SCAN'|'WATCHDOG_PRE_ADAPTIVE_CORRUPT'|'WATCHDOG_PRE_ADAPTIVE_ACTIVE'|'WATCHDOG_PRE_ADAPTIVE_PAGINATION'|'WATCHDOG_PARENT_STOP'|'WATCHDOG_TICK'|
 'CONTROLLER_PARENT'|'CONTROLLER_TICK'|'GATEWAY_TICK'|AdaptiveCollectionError['code'];
/** A deliberately content-free diagnostic boundary. The code identifies only
 * the failed trusted stage; SDK messages, resource contents and credentials
 * never cross the Node/Python RIC boundary. */
export class AdaptiveRegisteredHostStageError extends Error {
 constructor(readonly code:AdaptiveRegisteredHostFailureCode){super('adaptive registered host stage failed');this.name='AdaptiveRegisteredHostStageError';}
}
export function adaptiveRegisteredHostFailureMarker(error:unknown){
 return error instanceof AdaptiveRegisteredHostStageError?`ADAPTIVE_HOST_FAILED:${error.code}`:'ADAPTIVE_HOST_FAILED';
}
async function registeredStage<T>(code:AdaptiveRegisteredHostFailureCode,operation:()=>T|Promise<T>):Promise<T>{
 try{return await operation();}catch(error){if(error instanceof AdaptiveRegisteredHostStageError)throw error;
  throw new AdaptiveRegisteredHostStageError(error instanceof AdaptiveCollectionError?error.code:code);}
}
/** Explicit alternative RIC entry. Old file-bound hosts remain unchanged. Only
 * runtime configuration is loaded dynamically; no deploy/fund/activation here. */
export async function runInstalledRegisteredAdaptive(role:AdaptiveRegistryRole,packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);
 const maximum=role==='controller'?120000:role==='gateway'?15000:55000;
 if(!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<500||packet.remainingMilliseconds>maximum)throw Error('invalid registered host time budget');
 const profile=await registeredStage('REGISTERED_PROFILE',()=>parseAdaptiveRegistryDeployment(process.env.ADAPTIVE_RHO_REGISTRY_PROFILE??'',process.env.ADAPTIVE_RHO_REGISTRY_PROFILE_HASH??''));
 if(profile.executionEnvironment!=='aws')throw Error('production registry profile required');
 const invokedVersion=registeredInvocationVersion(profile,role,packet.context),
  credentials=(role==='controller'?adaptiveControllerCredentials:role==='gateway'?adaptiveLambdaCredentials:adaptiveWatchdogCredentials)(process.env,invokedVersion),
  runtime=await registeredStage('REGISTERED_RUNTIME',()=>installedAdaptiveHostRuntime());if(runtime.equation.sourceHash!==profile.validatorSourceHash)throw new AdaptiveRegisteredHostStageError('REGISTERED_RUNTIME');
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false,requestHandler:{connectionTimeout:1000,requestTimeout:3000}},
  raw=new DynamoDBClient({...config,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),ecsRaw=new ECSClient({...config,endpoint:'https://ecs.us-east-1.amazonaws.com'}),
  s3Raw=new S3Client({...config,endpoint:'https://s3.us-east-1.amazonaws.com',followRegionRedirects:false,forcePathStyle:false});
 try{return await adaptiveBounded(signal,packet.remainingMilliseconds-250,async bounded=>{
  const budget={remaining:role==='controller'?512:role==='gateway'?64:320,denied:false},db=boundedRegisteredClient(DynamoDBDocumentClient.from(raw),role,'db',bounded,budget),
   ecs=boundedRegisteredClient(ecsRaw,role,'ecs',bounded,budget),s3=boundedRegisteredClient(s3Raw,role,'s3',bounded,budget),
   objects=new AdaptiveVersionedObjects(s3,account(profile),profile.runtime.bucket,[`adaptive/${profile.adaptiveCampaign}/configuration/`],{calls:4,bytes:20*1048576,objectBytes:20*1048576,writes:0}),
   registry=new AdaptiveRuntimeRegistry(db,table,objects);
  const dispatch=registeredAdaptiveDispatch(role,profile,registry,async(loaded,event,context,s)=>{
   if(role==='watchdog'){
    if(!loaded)return registeredStage('WATCHDOG_PRE_REGISTRY',()=>preRegistryWatchdogTick(db,ecs,profile.runtime.cluster,Math.floor(Date.now()/1000),s));
    await registeredStage('WATCHDOG_PARENT_STOP',()=>propagateRegisteredParentStop(loaded,new ScientificCampaignStoreV2(db,table),new AdaptiveSessionStore(db,table,runtime.controller,loaded.binding.grantHash),s));
    return registeredStage('WATCHDOG_TICK',()=>adaptiveWatchdogHostTick(ecs,db,runtime.controller,loaded.watchdog,loaded.manifest.watchdogHash,Math.floor(Date.now()/1000),s));
   }
   if(!loaded)throw Error('registered runtime absent');
   if(role==='controller'){
    const parent=await registeredStage('CONTROLLER_PARENT',()=>new ScientificCampaignStoreV2(db,table).inspect(profile.parentCampaign));
    if(parent.digest!==loaded.binding.parentDigest||parent.revision!==loaded.binding.parentRevision||parent.state.cancelled)throw Error('registered parent changed');
    return registeredStage('CONTROLLER_TICK',()=>composeAdaptiveController(loaded.controller,loaded.manifest.controllerHash,Buffer.from(loaded.package.prepared.artifacts['source.json']),db,ecs,s3,runtime)(event,context,s));
   }
   const result=await registeredStage('GATEWAY_TICK',()=>composeAdaptiveGateway(loaded.gateway,db,ecs,runtime)(event,context,s));
   return {statusCode:200,headers:{'content-type':'application/json','cache-control':'no-store'},isBase64Encoded:false,body:encode(result)};
  });return registeredStage('REGISTERED_DISPATCH',()=>dispatch(packet.event,packet.context,bounded));
 });}finally{raw.destroy();ecsRaw.destroy();s3Raw.destroy();}
}
