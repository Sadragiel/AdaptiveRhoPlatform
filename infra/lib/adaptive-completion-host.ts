import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,TransactWriteCommand} from '@aws-sdk/lib-dynamodb';
import {S3Client,HeadObjectCommand,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {ECSClient,DescribeTasksCommand} from '@aws-sdk/client-ecs';
import {SFNClient,SendTaskSuccessCommand} from '@aws-sdk/client-sfn';
import {contentHash} from './cloud-worker-contract.js';
import {AdaptiveRuntimeRegistry,type AdaptiveRegistryObjects} from './adaptive-runtime-registry.js';
import {AdaptiveVersionedObjects} from './adaptive-versioned-objects.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {DynamoAdaptiveAcceptanceStore} from './adaptive-acceptance-store.js';
import {AdaptiveScientificCompletionStore,publishAdaptiveScientificPair,sendAdaptiveScientificCallback} from './adaptive-scientific-completion.js';
import {inspectAdaptiveScientificExecution,type AdaptiveScientificFinalizationPorts} from './adaptive-scientific-finalization.js';
import {parseScientificWorkV2} from './scientific-work-contract-v2.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid completion host fields');};
const isHash=(v:unknown)=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
export interface AdaptiveCompletionProfile {schemaVersion:'14B.adaptive-completion-profile.1';account:string;parents:string[];producerImageDigest:string;runtimeHash:string;runtimeInventoryHash:string;validatorSourceHash:string;executionEnvironment:'aws'|'local-simulation'}
type Loaded=Awaited<ReturnType<AdaptiveRuntimeRegistry['load']>>;
export function parseAdaptiveCompletionProfile(raw:string,pin:string):AdaptiveCompletionProfile{
 if(typeof raw!=='string'||Buffer.byteLength(raw)>8192||!isHash(pin)||contentHash(Buffer.from(raw))!==pin)throw Error('completion profile pin mismatch');
 const p=JSON.parse(raw) as AdaptiveCompletionProfile;exact(p,['schemaVersion','account','parents','producerImageDigest','runtimeHash','runtimeInventoryHash','validatorSourceHash','executionEnvironment']);
 if(p.schemaVersion!=='14B.adaptive-completion-profile.1'||typeof p.account!=='string'||p.account.length!==12||!/^\d{12}$/.test(p.account)||
  !Array.isArray(p.parents)||p.parents.length<1||p.parents.length>4||new Set(p.parents).size!==p.parents.length||p.parents.some(s=>typeof s!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(s)||/[\r\n]/.test(s))||
  !['aws','local-simulation'].includes(p.executionEnvironment)||[p.producerImageDigest,p.runtimeHash,p.runtimeInventoryHash,p.validatorSourceHash].some(s=>!isHash(s)))throw Error('invalid completion deployment profile');
 return p;
}
export interface AdaptiveCompletionComponents {
 store:Pick<AdaptiveScientificCompletionStore,'claimHostInvocation'|'checkBeforeSend'|'accept'|'claimCallback'|'verifyWorkflowResult'>;
 finalization:AdaptiveScientificFinalizationPorts;objects:AdaptiveRegistryObjects;
 sendSuccess(token:string,output:string,signal:AbortSignal):Promise<void>;
}
/** Trusted workflow-only host. Profile fixed in versioned Lambda configuration;
 * runtime package is grant-bound, never an arbitrary locator supplied by event.
 * Parent/controller execution ARN checks supplement, NEVER replace invocation IAM. */
export function boundAdaptiveCompletion(profile:AdaptiveCompletionProfile,registry:Pick<AdaptiveRuntimeRegistry,'load'>,
 components:(loaded:Loaded,signal:AbortSignal)=>Promise<AdaptiveCompletionComponents>,clock=()=>Math.floor(Date.now()/1000)){
 profile=parseAdaptiveCompletionProfile(JSON.stringify(profile),contentHash(Buffer.from(JSON.stringify(profile))));
 return async(event:any,context:{invokedFunctionArn:string;functionVersion:string;awsRequestId:string},signal:AbortSignal)=>{
  signal.throwIfAborted();exact(context,['invokedFunctionArn','functionVersion','awsRequestId']);
  if(typeof context.functionVersion!=='string'||!/^[1-9][0-9]{0,8}$/.test(context.functionVersion)||/[\r\n]/.test(context.functionVersion)||
   context.invokedFunctionArn!==`arn:aws:lambda:us-east-1:${profile.account}:function:adaptive-rho-dev-adaptive-completion:${context.functionVersion}`||
   typeof context.awsRequestId!=='string'||context.awsRequestId.length!==36||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(context.awsRequestId))throw Error('unbound completion Lambda identity');
  if(event?.operation==='complete')exact(event,['operation','executionArn','work']);
  else if(event?.operation==='verify-adaptive-pair')exact(event,['operation','executionArn','output']);else throw Error('unsupported completion operation');
  const body=event.operation==='complete'?JSON.stringify(event.work):null,work=body?parseScientificWorkV2(body,'execution'):null,
   parent=work?.experiment_id??event.output?.experimentId;
  if(!profile.parents.includes(parent))throw Error('completion parent not in deployed allowlist');
  const loaded=await registry.load(parent,signal),{binding:b,package:p}=loaded,now=clock();
  if(p.completionFunctionArn!==context.invokedFunctionArn||b.workflowExecutionArn.split(':')[4]!==profile.account||
   b.producerImageDigest!==profile.producerImageDigest||b.runtimeHash!==profile.runtimeHash||b.runtimeInventoryHash!==profile.runtimeInventoryHash||b.validatorSourceHash!==profile.validatorSourceHash||
   !Number.isSafeInteger(now)||now>=b.deadline||now<0||b.executionEnvironment!==profile.executionEnvironment)throw Error('completion runtime differs from deployment');
  // Bearer token is required only for complete, never stored in registry.
  if(body){const expected=JSON.parse(p.work);if(JSON.stringify({...parseScientificWorkV2(body,'execution'),callback_token_hash:work!.callbackTokenHash})!==JSON.stringify(expected)||event.executionArn!==loaded.controller.executionArn)throw Error('completion event differs from frozen input');}
  else if(event.executionArn!==b.workflowExecutionArn)throw Error('completion verification workflow mismatch');
  const ports=await components(loaded,signal);signal.throwIfAborted();
  if(!body)return ports.store.verifyWorkflowResult(p.work,event.output,event.executionArn,signal);
  const claim=await ports.store.claimHostInvocation(body,context.awsRequestId,context.invokedFunctionArn,loaded.registryHash,signal,loaded.registryVersion);
  const scope={campaign:b.adaptiveCampaign,initialSessionHash:b.initialSessionHash,lineageHash:b.lineageHash,runtimeInventoryHash:b.runtimeInventoryHash,
   validatorSourceHash:b.validatorSourceHash,runtime:loaded.controller.runtime,executionEnvironment:b.executionEnvironment};
  const receipt=await inspectAdaptiveScientificExecution(body,p.options,scope,ports.finalization,signal,clock);
  if(receipt.sessionDigest!==claim.sessionHash)throw Error('completion terminal session changed after claim');
  const pair=await publishAdaptiveScientificPair(body,receipt,p.bindingRaw,{...ports.objects,
   read:ports.objects.read.bind(ports.objects),putIfAbsent:ports.objects.putIfAbsent.bind(ports.objects),
   guard:()=>ports.store.checkBeforeSend(body,receipt.sessionDigest,signal)},signal);
  const accepted=await ports.store.accept(body,receipt,pair,signal);
  await sendAdaptiveScientificCallback(ports.store,body,{sendSuccess:ports.sendSuccess},signal);
  return {schemaVersion:'14B.adaptive-host-completed.1',experimentId:b.parentCampaign,completionHash:accepted.completionHash,callbackAcknowledged:true};
 };
}
export function adaptiveCompletionCredentials(env:NodeJS.ProcessEnv,version:string){
 if(env.AWS_REGION!=='us-east-1'||env.AWS_LAMBDA_FUNCTION_NAME!=='adaptive-rho-dev-adaptive-completion'||env.AWS_LAMBDA_FUNCTION_VERSION!==version||
  ['AWS_PROFILE','AWS_SHARED_CREDENTIALS_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'].some(k=>env[k]))throw Error('isolated completion Lambda credentials required');
 const c={accessKeyId:env.AWS_ACCESS_KEY_ID,secretAccessKey:env.AWS_SECRET_ACCESS_KEY,sessionToken:env.AWS_SESSION_TOKEN};
 if(Object.values(c).some(v=>typeof v!=='string'||!v||v.length>16384||/[\r\n]/.test(v)))throw Error('completion temporary credentials absent');return c as {accessKeyId:string;secretAccessKey:string;sessionToken:string};
}
export function boundedCompletionClient<T extends {send:any;config:any}>(client:T,service:'db'|'s3'|'ecs'|'sfn',signal:AbortSignal,budget:{remaining:number;denied:boolean}):T{
 const allowed={db:[GetCommand,TransactWriteCommand],s3:[HeadObjectCommand,GetObjectCommand,PutObjectCommand],ecs:[DescribeTasksCommand],sfn:[SendTaskSuccessCommand]}[service];
 return new Proxy(client,{get(target,key){if(key!=='send')return Reflect.get(target,key);return async(command:any)=>{
  signal.throwIfAborted();if(budget.denied||budget.remaining<=0||!command||
   !allowed.some(type=>Object.getPrototypeOf(command)===type.prototype))throw Error('completion SDK boundary refused');budget.remaining--;
  try{const r=await target.send(command,{abortSignal:signal});signal.throwIfAborted();return r;}catch(e){if(/AccessDenied|Unauthorized/.test((e as Error).name)){budget.denied=true;budget.remaining=0;}throw e;}
 };}});
}
/** The installed path and the offline container replay use identical
 * composition and invocation-wide caps. Ports are trusted host clients. */
export async function composeAdaptiveCompletion(profile:AdaptiveCompletionProfile,
 runtime:Awaited<ReturnType<typeof installedAdaptiveHostRuntime>>,
 clients:{db:DynamoDBDocumentClient;s3:S3Client;ecs:ECSClient;sfn:SFNClient},
 event:unknown,context:{invokedFunctionArn:string;functionVersion:string;awsRequestId:string},bounded:AbortSignal){
  const budget={remaining:512,denied:false},db=boundedCompletionClient(clients.db,'db',bounded,budget),s3=boundedCompletionClient(clients.s3,'s3',bounded,budget),
   ecs=boundedCompletionClient(clients.ecs,'ecs',bounded,budget),sfn=boundedCompletionClient(clients.sfn,'sfn',bounded,budget),table='adaptive-rho-dev-control-metadata',bucket=`adaptive-rho-dev-artifacts-${profile.account}-us-east-1`;
  // Registry read namespace has no writes. Derived campaign/parent paths are
  // checked again after the registry is anchored to admission and deployment.
  const registryObjects=new AdaptiveVersionedObjects(s3,profile.account,bucket,['adaptive/'],{calls:32,bytes:20*1048576,objectBytes:20*1048576,writes:0}),
   registry=new AdaptiveRuntimeRegistry(db,table,registryObjects);
  const handler=boundAdaptiveCompletion(profile,registry,async loaded=>{
   const b=loaded.binding,p=loaded.package,controller=loaded.controller,base=`jobs/v2/`,tail=`/${b.parentCampaign}/${b.configurationHash.slice(7)}/`,
    objects=new AdaptiveVersionedObjects(s3,profile.account,bucket,[`adaptive/${b.adaptiveCampaign}/`,...['generation','evaluation','training','selection','execution','reduction'].map(s=>base+s+tail)],{calls:384,bytes:64*1048576,objectBytes:20*1048576,writes:4}),
    parent=new ScientificCampaignStoreV2(db,table),sessions=new AdaptiveSessionStore(db,table,runtime.controller,b.grantHash),store=new AdaptiveScientificCompletionStore(db,table,p.bindingRaw,{parent,sessions,read:objects.read.bind(objects)}),
    acceptance=new DynamoAdaptiveAcceptanceStore(db,table);
   return {store,objects,finalization:{parent:{campaign:parent,completed:parent.completed.bind(parent),read:(key,version)=>objects.read(key,version,bounded)},sessions,
    receipts:{read:acceptance.read.bind(acceptance),putOnce:async()=>{throw Error('completion cannot author worker receipts');}},equation:runtime.equation,
    read:(ref,s)=>objects.read(ref.key,ref.version,s),observe:async(_dispatch,taskId,s)=>{const result=await ecs.send(new DescribeTasksCommand({cluster:controller.runtime.cluster,tasks:[taskId],include:['TAGS']}),{abortSignal:s});
     if(result.failures?.length||result.tasks?.length!==1||result.tasks[0].taskArn!==taskId)throw Error('completion task observation ambiguous');return result.tasks[0];}},
    sendSuccess:async(token,output,s)=>{await sfn.send(new SendTaskSuccessCommand({taskToken:token,output}),{abortSignal:s});}};
  });
  return handler(event,context,bounded);
}

/** Actual SDK composition, opt-in CLI entry only. No launch/stop/funding/IAM
 * capabilities and no client construction on import. Profile arrives through
 * versioned Lambda environment, avoiding a self-referential image digest. */
export async function runInstalledAdaptiveCompletion(packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);if(!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<1000||packet.remainingMilliseconds>120000)throw Error('invalid completion time budget');
 const profile=parseAdaptiveCompletionProfile(process.env.ADAPTIVE_RHO_COMPLETION_PROFILE??'',process.env.ADAPTIVE_RHO_COMPLETION_PROFILE_HASH??''),
  credentials=adaptiveCompletionCredentials(process.env,packet.context?.functionVersion),runtime=await installedAdaptiveHostRuntime();
 if(profile.executionEnvironment!=='aws'||runtime.equation.sourceHash!==profile.validatorSourceHash)throw Error('installed completion runtime differs');
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false,requestHandler:{connectionTimeout:1000,requestTimeout:3000}},
  raw=new DynamoDBClient({...config,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),s3Raw=new S3Client({...config,endpoint:'https://s3.us-east-1.amazonaws.com',followRegionRedirects:false,forcePathStyle:false}),
  ecsRaw=new ECSClient({...config,endpoint:'https://ecs.us-east-1.amazonaws.com'}),sfnRaw=new SFNClient({...config,endpoint:'https://states.us-east-1.amazonaws.com'});
 try{return await adaptiveBounded(signal,packet.remainingMilliseconds-250,bounded=>composeAdaptiveCompletion(
  profile,runtime,{db:DynamoDBDocumentClient.from(raw),s3:s3Raw,ecs:ecsRaw,sfn:sfnRaw},packet.event,packet.context,bounded));
 }finally{raw.destroy();s3Raw.destroy();ecsRaw.destroy();sfnRaw.destroy();}
}
