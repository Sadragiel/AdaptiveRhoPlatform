import type {Context} from 'aws-lambda';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {makeScientificControllerHostV2} from './scientific-controller-host-v2.js';
import {makeScientificObserverHostV2} from './scientific-observer-host-v2.js';
import {makeLaunchingDispatcherV2} from './scientific-launching-dispatcher-v2.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2,scientificUpstreamRegistryKeyV2,scientificUpstreamKinds,scientificUpstreamStages,
 type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2,type ScientificUpstreamKindV2} from './scientific-upstream-registry-v2.js';
const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid upstream event');};
export const scientificUpstreamRegistryReadTimingV2=Object.freeze({connectionTimeoutMs:5000,requestTimeoutMs:15000,abortAfterMs:20000,maxAttempts:2});
export interface UpstreamRegistryReaderV2 {read(signal:AbortSignal):Promise<unknown>;close():void}
function reader(p:ScientificUpstreamProfileV2):UpstreamRegistryReaderV2{
 const raw=new DynamoDBClient({region:'us-east-1',endpoint:'https://dynamodb.us-east-1.amazonaws.com',maxAttempts:scientificUpstreamRegistryReadTimingV2.maxAttempts,
  requestHandler:{connectionTimeout:scientificUpstreamRegistryReadTimingV2.connectionTimeoutMs,requestTimeout:scientificUpstreamRegistryReadTimingV2.requestTimeoutMs}}),db=DynamoDBDocumentClient.from(raw);
 return{read:async(signal)=>{signal.throwIfAborted();return(await db.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',
  Key:scientificUpstreamRegistryKeyV2(p.campaignId),ConsistentRead:true}),{abortSignal:signal})).Item;},close:()=>raw.destroy()};
}
type Handler=(event:any,context:Context)=>Promise<any>;
export type UpstreamDelegateV2=(kind:ScientificUpstreamKindV2,b:ScientificUpstreamBindingV2)=>Handler;
const delegate:UpstreamDelegateV2=(kind,b)=>kind==='controller'?makeScientificControllerHostV2(b.launch):
 kind==='observer'?makeScientificObserverHostV2(b.dispatcher.observer):makeLaunchingDispatcherV2(b.dispatcher,b.launch);
/** Resolve one immutable routing record; then invoke the EXISTING funded host.
 * No new algorithm, financial bypass, worker path, runtime funding, registry
 * writes or latest-version fallback. Entry modules are explicit opt-in; legacy
 * deployed handlers are unchanged. Runtime IAM must independently allow only
 * GetItem (no Put/Update/Delete) on SCIENTIFIC_UPSTREAM_RUNTIME#this-campaign. */
export function makeRegisteredScientificUpstreamV2(kind:ScientificUpstreamKindV2,profileRaw:string,profileHash:string,
 createReader:(p:ScientificUpstreamProfileV2)=>UpstreamRegistryReaderV2=reader,createDelegate:UpstreamDelegateV2=delegate,clock=()=>Math.floor(Date.now()/1000)):Handler{
 if(!scientificUpstreamKinds.includes(kind))throw Error('unknown upstream role');const p=parseScientificUpstreamProfileV2(profileRaw,profileHash);
 return async(event,context)=>{
  let port:UpstreamRegistryReaderV2|undefined,timer:ReturnType<typeof setTimeout>|undefined;const abort=new AbortController();
  try{
   const version=context.functionVersion,arn=`arn:aws:lambda:us-east-1:${p.account}:function:adaptive-rho-dev-scientific-${kind}:${version}`,
    remaining=context.getRemainingTimeInMillis();
   if(typeof version!=='string'||!/^[1-9][0-9]{0,8}$/.test(version)||/[\r\n]/.test(version)||context.invokedFunctionArn!==arn||
    !Number.isSafeInteger(remaining)||remaining<8000||remaining>30000||Buffer.byteLength(JSON.stringify(event)??'')>200000)throw Error('unbound upstream invocation');
   let parsed:ReturnType<typeof parseScientificWorkV2>;
   if(kind==='dispatcher'){exact(event,['work','executionArn','enteredTime']);parsed=parseScientificWorkV2(JSON.stringify(event.work),event.work?.task_class);}
   else{
    exact(event,kind==='observer'?['request','attempt']:['index','launchExecutionArn','operation','request']);
    exact(event.request,['body','stage','executionArn','parentDeadline','campaignDeadline']);
    if(kind==='observer'&&(!Number.isSafeInteger(event.attempt)||event.attempt<0||event.attempt>=64))throw Error('unbounded observer attempt');
    parsed=parseScientificWorkV2(event.request.body,event.request.stage);
    if(kind==='controller'){
     const executionPilot=p.schemaVersion==='14B.scientific-upstream-profile.2'&&parsed.task_class==='execution';
     const launch=event.operation==='launch'&&(event.index===0||(executionPilot&&event.index===1));
     const collect=executionPilot&&event.operation==='collect'&&Number.isSafeInteger(event.index)&&event.index>=0&&event.index<48;
     if(!launch&&!collect)throw Error('unbound scientific controller operation');
    }
   }
   const eligibleStage=p.schemaVersion==='14B.scientific-upstream-profile.2'||scientificUpstreamStages.some(stage=>stage===parsed.task_class);
   if(!eligibleStage||parsed.experiment_id!==p.campaignId||parsed.configuration_hash!==p.configurationHash)throw Error('foreign upstream stage');
   timer=setTimeout(()=>abort.abort(),scientificUpstreamRegistryReadTimingV2.abortAfterMs);port=createReader(structuredClone(p));
   const row=await port.read(abort.signal);abort.signal.throwIfAborted();
   const binding=readScientificUpstreamRegistryItemV2(p,row),expected=kind==='controller'?binding.launch.controllerArn:kind==='observer'?binding.dispatcher.observer.observerPlan.functionArn:binding.dispatcher.dispatcherArn;
   const now=clock();if(expected!==context.invokedFunctionArn||!Number.isSafeInteger(now)||now<0||now>=binding.launch.deadline||binding.launch.deadline-now>86400)throw Error('inactive upstream binding');
   clearTimeout(timer);timer=undefined;port.close();port=undefined;
   return await createDelegate(kind,structuredClone(binding))(event,context);
  }catch(error){
   // Keep permission failure identifiable, but never expose event/token text.
   const denied=/AccessDenied|Unauthorized/.test((error as Error)?.name??'');
   throw Object.assign(Error(denied?'upstream registry access denied; stop and inspect permissions':'scientific upstream binding unconfirmed; reconcile before retry'),{name:denied?'AccessDeniedException':'Error'});
  }finally{if(timer)clearTimeout(timer);abort.abort();if(port)try{port.close();}catch{throw Error('scientific upstream cleanup unconfirmed');}}
 };
}
