import {readFile,stat} from 'node:fs/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,ScanCommand,UpdateCommand,TransactWriteCommand} from '@aws-sdk/lib-dynamodb';
import {ECSClient,ListTasksCommand,DescribeTasksCommand,StopTaskCommand} from '@aws-sdk/client-ecs';
import {contentHash} from './cloud-worker-contract.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {AdaptiveTaskLifecycle,validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';
import type {AdaptiveProcessor} from './adaptive-controller-process.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {DurableAdmission,watchdogTick} from './durable-execution.js';
import {EpochResultStore} from './epoch-result-store.js';
import {reconcileEpochTask} from './epoch-watchdog.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {reconcileScientificInventoryTaskV2} from './scientific-watchdog-v2.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const table='adaptive-rho-dev-control-metadata';
const hash=(v:unknown):v is string=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==keys.sort().join('|'))throw Error('invalid watchdog shape');};
export interface AdaptiveWatchdogScope {
 schemaVersion:'14B.adaptive-watchdog-scope.1';cluster:string;functionArn:string;functionVersion:string;
 campaigns:{campaign:string;grantHash:string;initialSessionHash:string;runtime:AdaptiveTaskRuntime}[];
}
export function parseAdaptiveWatchdogScope(bytes:Buffer,pin:string):AdaptiveWatchdogScope {
 if(bytes.length>65536||!hash(pin)||contentHash(bytes)!==pin)throw Error('watchdog scope hash mismatch');
 const s=JSON.parse(bytes.toString()) as AdaptiveWatchdogScope;exact(s,['schemaVersion','cluster','functionArn','functionVersion','campaigns']);
 const match=/^arn:aws:ecs:us-east-1:([0-9]{12}):cluster\/adaptive-rho-dev-execution$/.exec(s.cluster);
 if(s.schemaVersion!=='14B.adaptive-watchdog-scope.1'||!match||/[\r\n]/.test(s.cluster)||typeof s.functionVersion!=='string'||
  !/^[1-9][0-9]{0,9}$/.test(s.functionVersion)||/[\r\n]/.test(s.functionVersion)||
  s.functionArn!==`arn:aws:lambda:us-east-1:${match[1]}:function:adaptive-rho-dev-adaptive-watchdog:${s.functionVersion}`||
  !Array.isArray(s.campaigns)||s.campaigns.length<1||s.campaigns.length>4||new Set(s.campaigns.map(c=>c.campaign)).size!==s.campaigns.length)
  throw Error('unapproved watchdog scope');
 for(const c of s.campaigns){
  exact(c,['campaign','grantHash','initialSessionHash','runtime']);validateAdaptiveRuntime(c.runtime);
  if(typeof c.campaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(c.campaign)||/[\r\n]/.test(c.campaign)||
   !hash(c.grantHash)||!hash(c.initialSessionHash)||c.runtime.cluster!==s.cluster)throw Error('unbound watchdog campaign');
 }
 return s;
}

/** Bound all old/new SDK paths to the SAME signal and invocation-wide call cap.
 * The process has no start-task or publication capability. Deployment IAM must
 * independently enforce these boundaries. AccessDenied poisons subsequent sends. */
export function boundedWatchdogClient<T extends {send:any;config:any}>(client:T,service:'ecs'|'dynamodb',signal:AbortSignal,budget:{remaining:number}):T {
 let denied=false;
 const allowed=service==='ecs'?[ListTasksCommand,DescribeTasksCommand,StopTaskCommand]:[GetCommand,ScanCommand,UpdateCommand,TransactWriteCommand];
 return new Proxy(client,{get(target,key){
  if(key!=='send')return Reflect.get(target,key);
  return async(command:any)=>{
   signal.throwIfAborted();if(denied||budget.remaining<=0||!command||
    !allowed.some(type=>Object.getPrototypeOf(command)===type.prototype))throw Error('watchdog SDK boundary refused');
   budget.remaining--;
   try {const result=await target.send(command,{abortSignal:signal});signal.throwIfAborted();return result;}
   catch(error:any){if(/AccessDenied|Unauthorized/.test(error?.name??'')){denied=true;budget.remaining=0;}throw error;}
  };
 }});
}

/** No controller ticks, observations, results, reserve/start, funding, or source
 * publication here. Independent inventory+deadline reconciliation only. */
export async function adaptiveWatchdogHostTick(ecs:ECSClient,db:DynamoDBDocumentClient,processor:AdaptiveProcessor,
 scope:AdaptiveWatchdogScope,scopeHash:string,now:number,signal:AbortSignal) {
 scope=parseAdaptiveWatchdogScope(Buffer.from(JSON.stringify(scope)),scopeHash);
 if(!Number.isSafeInteger(now)||now<0||await ecs.config.region()!=='us-east-1'||await db.config.region()!=='us-east-1'||
  await ecs.config.maxAttempts()!==1||await db.config.maxAttempts()!==1)throw Error('invalid watchdog runtime');
 const budget={remaining:256};ecs=boundedWatchdogClient(ecs,'ecs',signal,budget);db=boundedWatchdogClient(db,'dynamodb',signal,budget);
 const ledger=new DurableAdmission(db),epochs=new EpochResultStore(db,table),scientific=new ScientificCampaignStoreV2(db,table);
 let inventoryComplete=false;
 // Defer the OLD heartbeat. Both readiness indicators commit atomically only
 // after inventory plus all known active session bindings have been reconciled.
 ledger.recordHeartbeat=async(n:number)=>{if(n!==now)throw Error('watchdog clock mismatch');inventoryComplete=true;};
 const seen=new Set<string>(),bindings=new Map(scope.campaigns.map(c=>{
  const store=new AdaptiveSessionStore(db,table,processor,c.grantHash,()=>now);
  return [c.campaign,{scope:c,store,life:new AdaptiveTaskLifecycle(ecs,store,c.runtime,()=>now)}] as const;
 }));
 const checked=async(campaign:string)=>{
  const b=bindings.get(campaign);if(!b)throw Error('adaptive campaign absent from watchdog scope');
  const snapshot=await b.store.inspect(campaign,signal);
  if(snapshot.initialDigest!==b.scope.initialSessionHash)throw Error('watchdog initial session mismatch');
  return {b,snapshot};
 };
 const result=await watchdogTick(ecs,ledger,scope.cluster,now,
  arn=>reconcileEpochTask(ecs,ledger,epochs,scope.cluster,arn,now),
  (arn,tags)=>reconcileScientificInventoryTaskV2(ecs,scientific,scope.cluster,arn,tags,now),
  async(arn,tags)=>{
   if(!tags.AdaptiveCampaignId||!tags.AdaptiveAttemptId)throw Error('adaptive watchdog tags incomplete');
   const {b}=await checked(tags.AdaptiveCampaignId),status=await b.life.reconcile(tags.AdaptiveCampaignId,tags.AdaptiveAttemptId,arn,signal);
   seen.add(tags.AdaptiveCampaignId+'|'+tags.AdaptiveAttemptId);return status;
  });
 const recovered:string[]=[];
 // ListTasks absence is NOT evidence that a durable reservation has stopped.
 // Follow strong stored bindings; uncertain unattached dispatches fail closed.
 for(const [campaign,b]of bindings){
  const row=(await db.send(new GetCommand({TableName:table,Key:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'SESSION'},ConsistentRead:true}))).Item;
  if(!row)continue; // Pre-grant deployment readiness; no session means no start.
  const {snapshot}=await checked(campaign),state=JSON.parse(snapshot.canonical);
  for(const ticket of state.Campaign.Starts.filter((t:any)=>!t.TaskStopped)){
   if(seen.has(campaign+'|'+ticket.Token))continue;
   const attachment=state.Tasks.find((t:any)=>t.Token===ticket.Token);
   const status=attachment?await b.life.reconcile(campaign,ticket.Token,attachment.TaskId,signal):await b.life.discover(campaign,ticket.Token,signal);
   recovered.push(campaign+'|'+ticket.Token);
   if(status==='STOP_REQUESTED'&&attachment&&!result.stopRequested.includes(attachment.TaskId))result.stopRequested.push(attachment.TaskId);
  }
 }
 signal.throwIfAborted();if(!inventoryComplete)throw Error('watchdog inventory incomplete');
 await db.send(new UpdateCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},
  UpdateExpression:'SET last_success = :now, adaptive_last_success = :now, adaptive_version = :version, adaptive_scope_hash = :scope',
  ConditionExpression:'attribute_not_exists(last_success) OR last_success <= :now',
  ExpressionAttributeValues:{':now':now,':version':'14B.adaptive-watchdog.1',':scope':scopeHash}}));
 return {schemaVersion:'14B.adaptive-watchdog-result.1',...result,reconciledUnlisted:recovered.length,healthyAt:now,sdkCalls:256-budget.remaining,scopeHash};
}

export function adaptiveWatchdogCredentials(env:NodeJS.ProcessEnv,version:string){
 if(env.AWS_REGION!=='us-east-1'||env.AWS_LAMBDA_FUNCTION_NAME!=='adaptive-rho-dev-adaptive-watchdog'||env.AWS_LAMBDA_FUNCTION_VERSION!==version||
  ['AWS_PROFILE','AWS_SHARED_CREDENTIALS_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'].some(k=>env[k]))throw Error('watchdog requires isolated Lambda credentials');
 const c={accessKeyId:env.AWS_ACCESS_KEY_ID,secretAccessKey:env.AWS_SECRET_ACCESS_KEY,sessionToken:env.AWS_SESSION_TOKEN};
 if(Object.values(c).some(v=>typeof v!=='string'||!v||v.length>16384||/[\r\n]/.test(v)))throw Error('watchdog temporary credentials absent');
 return c as {accessKeyId:string;secretAccessKey:string;sessionToken:string};
}
export async function runInstalledAdaptiveWatchdog(packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);exact(packet.event,['schemaVersion']);exact(packet.context,['invokedFunctionArn','functionVersion']);
 if(packet.event.schemaVersion!=='14B.adaptive-watchdog-request.1'||!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<1000||packet.remainingMilliseconds>55000)
  throw Error('invalid watchdog invocation');
 const path='/app/watchdog-scope.json';if((await stat(path)).size>65536)throw Error('watchdog binding oversized');
 const bytes=await readFile(path),pin=process.env.ADAPTIVE_RHO_WATCHDOG_SCOPE_HASH??'',scope=parseAdaptiveWatchdogScope(bytes,pin);
 if(bytes.toString()!==JSON.stringify(scope)||packet.context.invokedFunctionArn!==scope.functionArn||packet.context.functionVersion!==scope.functionVersion)throw Error('unbound watchdog invocation');
 const credentials=adaptiveWatchdogCredentials(process.env,scope.functionVersion),runtime=await installedAdaptiveHostRuntime();
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false,requestHandler:{connectionTimeout:1000,requestTimeout:3000}};
 const raw=new DynamoDBClient({...config,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),db=DynamoDBDocumentClient.from(raw),ecs=new ECSClient({...config,endpoint:'https://ecs.us-east-1.amazonaws.com'});
 try{return await adaptiveBounded(signal,packet.remainingMilliseconds-250,bounded=>adaptiveWatchdogHostTick(ecs,db,runtime.controller,scope,pin,Math.floor(Date.now()/1000),bounded));}
 finally{raw.destroy();ecs.destroy();}
}
