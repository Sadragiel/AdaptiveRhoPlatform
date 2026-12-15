import {readFile,stat} from 'node:fs/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ECSClient} from '@aws-sdk/client-ecs';
import {S3Client} from '@aws-sdk/client-s3';
import {contentHash} from './cloud-worker-contract.js';
import {adaptiveCampaignTick,type AdaptiveCampaignPorts} from './adaptive-campaign-tick.js';
import {adaptiveControllerCost,parseAdaptiveControllerScope,type AdaptiveControllerScope} from './adaptive-controller-scope.js';
import {DynamoAdaptiveTickJournal,type AdaptiveTickJournal} from './adaptive-controller-journal.js';
import {AdaptiveControllerInputs} from './adaptive-controller-input.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {AdaptiveTaskLifecycle} from './adaptive-task-lifecycle.js';
import {DynamoAdaptiveInboxReader} from './adaptive-inbox-reader.js';
import {DynamoAdaptiveAcceptanceStore} from './adaptive-acceptance-store.js';
import {collectAdaptiveInboxResult} from './adaptive-result-discovery.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('invalid controller request fields');};
export interface AdaptiveControllerContext {invokedFunctionArn:string;functionVersion:string;awsRequestId:string}
/** No arbitrary command, cost, campaign, runtime or input accepted from caller.
 * Lambda IAM must restrict this qualified version to the approved workflow role;
 * executionArn in JSON is a scope check, NOT a substitute for platform IAM. */
export function boundAdaptiveController(scope:AdaptiveControllerScope,scopeHash:string,ports:Omit<AdaptiveCampaignPorts,'estimatedCostMicroUsd'>,
 journal:AdaptiveTickJournal,clock=()=>Date.now(),tokenFactory?:()=>string){
 scope=parseAdaptiveControllerScope(Buffer.from(JSON.stringify(scope)),scopeHash);
 return async(event:any,context:AdaptiveControllerContext,signal:AbortSignal)=>{
  exact(event,['schemaVersion','executionArn','sequence']);exact(context,['invokedFunctionArn','functionVersion','awsRequestId']);
  if(event.schemaVersion!=='14B.adaptive-tick-request.1'||event.executionArn!==scope.executionArn||!Number.isSafeInteger(event.sequence)||event.sequence<0||event.sequence>=scope.maximumTicks||
   context.invokedFunctionArn!==scope.functionArn||context.functionVersion!==scope.functionVersion||typeof context.awsRequestId!=='string'||
   context.awsRequestId.length!==36||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(context.awsRequestId))throw Error('unbound controller invocation');
  signal.throwIfAborted();const key={scopeHash,executionArn:event.executionArn,sequence:event.sequence,owner:context.awsRequestId};
  const before=await ports.sessions.inspect(scope.campaign,signal);
  adaptiveControllerCost(scope,before.canonical,before.initialDigest,event.sequence,false);
  const claim=await journal.begin(key,signal);if(claim.status==='replayed')return {...JSON.parse(claim.canonical),replayed:true};
  adaptiveControllerCost(scope,before.canonical,before.initialDigest,event.sequence);
  const estimatedCostMicroUsd=async(s:AbortSignal)=>{const snap=await ports.sessions.inspect(scope.campaign,s);return adaptiveControllerCost(scope,snap.canonical,snap.initialDigest,event.sequence);};
  const tick=await adaptiveCampaignTick({...ports,estimatedCostMicroUsd},scope.campaign,signal,clock,tokenFactory);
  const after=await ports.sessions.inspect(scope.campaign,signal),estimate=adaptiveControllerCost(scope,after.canonical,after.initialDigest,event.sequence);
  const result={schemaVersion:'14B.adaptive-tick-result.1',campaign:scope.campaign,sequence:event.sequence,status:tick.status,
   beforeHash:contentHash(Buffer.from(before.canonical)),afterHash:contentHash(Buffer.from(after.canonical)),estimatedCostMicroUsd:estimate,
   costEvidenceHash:scope.cost.evidenceHash,reservationIsBilledCost:false};
  await journal.complete(key,JSON.stringify(result),signal);return {...result,replayed:false};
 };
}
export function adaptiveControllerCredentials(env:NodeJS.ProcessEnv,version:string){
 if(env.AWS_REGION!=='us-east-1'||env.AWS_LAMBDA_FUNCTION_NAME!=='adaptive-rho-dev-adaptive-controller'||env.AWS_LAMBDA_FUNCTION_VERSION!==version||
  ['AWS_PROFILE','AWS_SHARED_CREDENTIALS_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'].some(k=>env[k]))throw Error('controller requires isolated Lambda credentials');
 const c={accessKeyId:env.AWS_ACCESS_KEY_ID,secretAccessKey:env.AWS_SECRET_ACCESS_KEY,sessionToken:env.AWS_SESSION_TOKEN};
 if(Object.values(c).some(v=>typeof v!=='string'||!v||v.length>16384||/[\r\n]/.test(v)))throw Error('controller temporary credentials absent');
 return c as {accessKeyId:string;secretAccessKey:string;sessionToken:string};
}
/** Shared actual composition: file-bound and registry-bound hosts use the same
 * controller, journal, collectors and lifecycle, not competing implementations. */
export function composeAdaptiveController(scope:AdaptiveControllerScope,pin:string,source:Uint8Array,
 db:ReturnType<typeof DynamoDBDocumentClient.from>,ecs:ECSClient,s3:S3Client,runtime:Awaited<ReturnType<typeof installedAdaptiveHostRuntime>>){
 const table='adaptive-rho-dev-control-metadata',sessions=new AdaptiveSessionStore(db,table,runtime.controller,scope.grantHash),
  inbox=new DynamoAdaptiveInboxReader(db,table,scope),receipts=new DynamoAdaptiveAcceptanceStore(db,table),
  inputs=new AdaptiveControllerInputs(s3,scope,source),journal=new DynamoAdaptiveTickJournal(db,table,scope,pin);
 return boundAdaptiveController(scope,pin,{sessions,tasks:new AdaptiveTaskLifecycle(ecs,sessions,scope.runtime),inbox,
  inputForPlan:(plan,bounded)=>inputs.forPlan(plan,bounded),collect:(campaign,token,bounded)=>collectAdaptiveInboxResult({sessions,inbox,receipts,equation:runtime.equation,s3},campaign,token,scope.runtimeInventoryHash,bounded)},journal);
}
/** Cloud-capable opt-in entry, not called on import. No funding/create-session
 * path: separate approved preparation must install source/scope and fund grant. */
export async function runInstalledAdaptiveController(packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);
 if(!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<1000||packet.remainingMilliseconds>120000)throw Error('invalid controller execution budget');
 const scopePath='/app/controller-scope.json',sourcePath='/app/controller-input.json';
 if((await stat(scopePath)).size>32768||(await stat(sourcePath)).size>12*1024*1024)throw Error('controller binding oversized');
 const rawScope=await readFile(scopePath),pin=process.env.ADAPTIVE_RHO_CONTROLLER_SCOPE_HASH??'',scope=parseAdaptiveControllerScope(rawScope,pin),source=await readFile(sourcePath);
 // Scope wire is canonical so the entry and in-memory factory pin identical bytes.
 if(rawScope.toString()!==JSON.stringify(scope)||contentHash(source)!==scope.sourceBundleHash)throw Error('controller binding changed');
 const credentials=adaptiveControllerCredentials(process.env,scope.functionVersion),runtime=await installedAdaptiveHostRuntime();
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false,requestHandler:{connectionTimeout:1000,requestTimeout:3000}};
 const raw=new DynamoDBClient({...config,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),db=DynamoDBDocumentClient.from(raw),
  ecs=new ECSClient({...config,endpoint:'https://ecs.us-east-1.amazonaws.com'}),
  s3=new S3Client({...config,endpoint:'https://s3.us-east-1.amazonaws.com',followRegionRedirects:false,forcePathStyle:false}),table='adaptive-rho-dev-control-metadata';
 try{
  const handler=composeAdaptiveController(scope,pin,source,db,ecs,s3,runtime);
  return await adaptiveBounded(signal,packet.remainingMilliseconds-250,bounded=>handler(packet.event,packet.context,bounded));
 }finally{raw.destroy();ecs.destroy();s3.destroy();}
}
