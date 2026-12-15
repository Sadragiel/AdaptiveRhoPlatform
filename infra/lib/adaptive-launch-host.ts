import {readFile,stat} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {brotliCompressSync,brotliDecompressSync,constants as zlibConstants} from 'node:zlib';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,TransactWriteCommand} from '@aws-sdk/lib-dynamodb';
import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import {SFNClient,DescribeStateMachineCommand,StartExecutionCommand} from '@aws-sdk/client-sfn';
import {contentHash} from './cloud-worker-contract.js';
import {boundAdaptiveLaunch,type AdaptiveLaunchPhase} from './adaptive-launch-coordinator.js';
import {bindAdaptiveLaunchCapsule} from './adaptive-launch-capsule.js';
import {verifyAdaptiveLaunchEvidence} from './adaptive-launch-evidence.js';
import {AdaptiveVersionedObjects} from './adaptive-versioned-objects.js';
import {AdaptiveRuntimeRegistry} from './adaptive-runtime-registry.js';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...k].sort().join('|'))throw Error('invalid launch host fields');};
const inlineCapsuleVersion='14B.inline-capsule.1';
/** Deployment-bound capsule transport. The S3 version remains durable audit
 * evidence, but launch no longer depends on a cold network read before it can
 * validate the capsule. The encoded binding is kept below Lambda's 4 KiB
 * aggregate environment limit and is content-addressed before and after
 * bounded decompression. */
export function encodeAdaptiveLaunchInlineCapsule(referenceRaw:string,capsuleRaw:string){
 const reference=parseAdaptiveLaunchReference(referenceRaw),bytes=Buffer.from(capsuleRaw);
 if(bytes.byteLength!==reference.bytes||contentHash(bytes)!==reference.sha256)throw Error('launch capsule source mismatch');
 const compressed=brotliCompressSync(bytes,{params:{[zlibConstants.BROTLI_PARAM_QUALITY]:11,[zlibConstants.BROTLI_PARAM_MODE]:zlibConstants.BROTLI_MODE_TEXT}}),
  raw=JSON.stringify({v:inlineCapsuleVersion,h:reference.sha256,n:reference.bytes,b:compressed.toString('base64')});
 if(Buffer.byteLength(raw)+Buffer.byteLength('ADAPTIVE_RHO_LAUNCH_CAPSULE')>4000)throw Error('inline launch capsule exceeds bounded environment');
 return raw;
}
export function parseAdaptiveLaunchInlineCapsule(raw:string){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>4000)throw Error('invalid inline launch capsule');
 const value=JSON.parse(raw);exact(value,['v','h','n','b']);
 if(value.v!==inlineCapsuleVersion||typeof value.h!=='string'||!/^sha256:[a-f0-9]{64}$/.test(value.h)||
  !Number.isSafeInteger(value.n)||value.n<1||value.n>200000||typeof value.b!=='string'||value.b.length<1||value.b.length>3900)throw Error('invalid inline launch capsule');
 const compressed=Buffer.from(value.b,'base64');if(compressed.toString('base64')!==value.b)throw Error('noncanonical inline launch capsule');
 const bytes=brotliDecompressSync(compressed,{maxOutputLength:200000});
 if(bytes.byteLength!==value.n||contentHash(bytes)!==value.h)throw Error('inline launch capsule content mismatch');
 return bytes;
}
/** Must stay within AdaptiveVersionedObjects' constructor ceiling. The source
 * verifier itself is capped at 16 MiB, so 64 MiB preserves ample headroom
 * without making the installed launch path reject its own transport. */
export const adaptiveLaunchObjectLimits=Object.freeze({calls:800,bytes:64*1048576,objectBytes:20*1048576,writes:0,readAttempts:2,retryDelayMilliseconds:100});
export const adaptiveLaunchTransportTimeouts=Object.freeze({
 mutation:Object.freeze({connectionTimeout:1000,requestTimeout:3000}),
 exactVersionRead:Object.freeze({connectionTimeout:3000,requestTimeout:15000}),
});
export type AdaptiveLaunchFailureCode=Exclude<AdaptiveLaunchPhase,'LAUNCH_ADMISSION'>|
 'LAUNCH_CAPSULE_AUTH'|'LAUNCH_CAPSULE_TRANSPORT'|'LAUNCH_CAPSULE_METADATA'|'LAUNCH_CAPSULE_BINDING'|'LAUNCH_CAPSULE_IDENTITY'|'LAUNCH_CAPSULE_OTHER'|
 'LAUNCH_ADMISSION_AUTH'|'LAUNCH_ADMISSION_CONDITION'|'LAUNCH_ADMISSION_OTHER';
export class AdaptiveLaunchStageError extends Error{
 constructor(readonly code:AdaptiveLaunchFailureCode){super('adaptive launch stage failed');this.name='AdaptiveLaunchStageError';}
}
export function adaptiveLaunchFailureMarker(error:unknown){
 return error instanceof AdaptiveLaunchStageError?`ADAPTIVE_HOST_FAILED:${error.code}`:'ADAPTIVE_HOST_FAILED';
}
export function classifiedAdaptiveLaunchFailure(phase:AdaptiveLaunchPhase,error:unknown){
 if(error instanceof AdaptiveLaunchStageError)return error;
 if(phase!=='LAUNCH_ADMISSION')return new AdaptiveLaunchStageError(phase);
 const name=String((error as {name?:unknown})?.name??'');
 return new AdaptiveLaunchStageError(/AccessDenied|Unauthorized/.test(name)?'LAUNCH_ADMISSION_AUTH':
  name==='TransactionCanceledException'?'LAUNCH_ADMISSION_CONDITION':'LAUNCH_ADMISSION_OTHER');
}
export function parseAdaptiveLaunchReference(raw:string){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>2048)throw Error('invalid launch reference');const r=JSON.parse(raw);exact(r,['key','version','sha256','bytes']);
 if(JSON.stringify(r)!==raw||typeof r.sha256!=='string'||r.sha256.length!==71||!/^sha256:[a-f0-9]{64}$/.test(r.sha256)||
  typeof r.key!=='string'||!new RegExp(`^adaptive-launch/v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}/${r.sha256.slice(7)}.json$`).test(r.key)||/[\r\n]/.test(r.key)||
  typeof r.version!=='string'||r.version==='null'||r.version.length<1||r.version.length>1024||/[\x00-\x1f\x7f]/.test(r.version)||
  !Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>200000)throw Error('unbound immutable launch configuration');return r as {key:string;version:string;sha256:string;bytes:number};
}
export function adaptiveLaunchCredentials(env:NodeJS.ProcessEnv,arn:string,version:string){
 const m=typeof arn==='string'?/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-adaptive-launch:([1-9][0-9]{0,8})$/.exec(arn):null;
 if(!m||/[\r\n]/.test(arn)||m[2]!==version||env.AWS_REGION!=='us-east-1'||env.AWS_LAMBDA_FUNCTION_NAME!=='adaptive-rho-dev-adaptive-launch'||env.AWS_LAMBDA_FUNCTION_VERSION!==version||
  ['AWS_PROFILE','AWS_SHARED_CREDENTIALS_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'].some(k=>env[k]))throw Error('isolated launch Lambda required');
 const credentials={accessKeyId:env.AWS_ACCESS_KEY_ID,secretAccessKey:env.AWS_SECRET_ACCESS_KEY,sessionToken:env.AWS_SESSION_TOKEN};
 if(Object.values(credentials).some(v=>typeof v!=='string'||!v||v.length>16384||/[\r\n]/.test(v)))throw Error('launch temporary credentials absent');
 return {account:m[1],credentials:credentials as {accessKeyId:string;secretAccessKey:string;sessionToken:string}};
}
export function boundedAdaptiveLaunchClient<T extends {send:any;config:any}>(client:T,service:'db'|'s3'|'sfn',signal:AbortSignal,budget:{remaining:number;denied:boolean}):T{
 // The bundled SDK can rename command constructors. Authorize exact prototypes.
 const allowed={db:[GetCommand,TransactWriteCommand],s3:[GetObjectCommand],sfn:[DescribeStateMachineCommand,StartExecutionCommand]}[service];
 return new Proxy(client,{get(target,key){if(key!=='send')return Reflect.get(target,key);return async(command:any)=>{
  signal.throwIfAborted();if(budget.denied||budget.remaining<=0||!command||
   !allowed.some(type=>Object.getPrototypeOf(command)===type.prototype))throw Error('launch SDK boundary refused');budget.remaining--;
  try{const value=await target.send(command,{abortSignal:signal});signal.throwIfAborted();return value;}catch(e){if(/AccessDenied|Unauthorized/.test((e as Error).name)){budget.denied=true;budget.remaining=0;}throw e;}
 };}});
}
/** Explicit opt-in SDK entry. Not imported by legacy deployed handlers. Has no
 * ECS, IAM, deployment, stop/refund or callback-send client. One launch only,
 * via atomic acknowledgement in AdaptiveControllerStartStore. */
export async function runInstalledAdaptiveLaunch(packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);exact(packet.context,['invokedFunctionArn','functionVersion','awsRequestId']);
 if(!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<1500||packet.remainingMilliseconds>120000)throw Error('unbounded launch duration');
 const {account,credentials}=adaptiveLaunchCredentials(process.env,packet.context.invokedFunctionArn,packet.context.functionVersion),
  runtime=await installedAdaptiveHostRuntime(),
  installed={hostCodeHash:'',hostRuntimeManifestHash:''};
 for(const [name,path]of [['hostCodeHash','/app/host.cjs'],['hostRuntimeManifestHash','/app/host-runtime.json']] as const){
  if((await stat(path)).size>20*1048576)throw Error('installed launch code oversized');installed[name]=contentHash(await readFile(path));
 }
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false},
  mutationRequestHandler=adaptiveLaunchTransportTimeouts.mutation,
  // Lambda cold connections to S3 can exceed one second even when the exact
  // versioned read is healthy. Keep the existing two-attempt read bound and
  // SDK maxAttempts=1, but give each read enough time to establish TLS and
  // receive the immutable object. Mutation clients retain the tighter bound.
  exactReadRequestHandler=adaptiveLaunchTransportTimeouts.exactVersionRead,
  raw=new DynamoDBClient({...config,requestHandler:mutationRequestHandler,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),
  s3Raw=new S3Client({...config,requestHandler:exactReadRequestHandler,endpoint:'https://s3.us-east-1.amazonaws.com',forcePathStyle:false,followRegionRedirects:false}),
  sfnRaw=new SFNClient({...config,requestHandler:mutationRequestHandler,endpoint:'https://states.us-east-1.amazonaws.com'});
 let phase:AdaptiveLaunchPhase='LAUNCH_IDENTITY';
 try{return await adaptiveBounded(signal,packet.remainingMilliseconds-250,async bounded=>{
  const budget={remaining:1024,denied:false},db=boundedAdaptiveLaunchClient(DynamoDBDocumentClient.from(raw),'db',bounded,budget),s3=boundedAdaptiveLaunchClient(s3Raw,'s3',bounded,budget),
   sfn=boundedAdaptiveLaunchClient(sfnRaw,'sfn',bounded,budget),bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`,table='adaptive-rho-dev-control-metadata';
  phase='LAUNCH_EVIDENCE';let bytes:Buffer;try{bytes=parseAdaptiveLaunchInlineCapsule(process.env.ADAPTIVE_RHO_LAUNCH_CAPSULE??'');}
  catch{throw new AdaptiveLaunchStageError('LAUNCH_CAPSULE_BINDING');}
  let capsule:ReturnType<typeof bindAdaptiveLaunchCapsule>;try{capsule=bindAdaptiveLaunchCapsule(Buffer.from(bytes).toString(),packet.context);}
  catch{throw new AdaptiveLaunchStageError('LAUNCH_CAPSULE_BINDING');}
  const envelope=capsule.envelope,p=envelope.profile;
  if(p.executionEnvironment!=='aws'||p.runtime.cluster.split(':')[4]!==account||p.validatorSourceHash!==runtime.equation.sourceHash||envelope.invokerArn!==packet.context.invokedFunctionArn)
   throw new AdaptiveLaunchStageError('LAUNCH_CAPSULE_IDENTITY');
  const tail=`/${p.parentCampaign}/${envelope.configurationHash.slice(7)}/`,objects=new AdaptiveVersionedObjects(s3,account,bucket,
   [...['generation','evaluation','training','selection'].map(s=>'jobs/v2/'+s+tail),`adaptive/${p.adaptiveCampaign}/configuration/`],
   adaptiveLaunchObjectLimits),registry=new AdaptiveRuntimeRegistry(db,table,objects),parent=new ScientificCampaignStoreV2(db,table);
  const handler=boundAdaptiveLaunch(capsule.envelopeRaw,contentHash(Buffer.from(capsule.envelopeRaw)),{db,table,registry,processor:runtime.controller,
   parent:{campaign:parent,completed:parent.completed.bind(parent),read:(key,version)=>objects.read(key,version,bounded)},
   verifyEvidence:async e=>{verifyAdaptiveLaunchEvidence(e,capsule.financialEvidence,capsule.serviceReview,installed,Math.floor(Date.now()/1000));},
   sleep:async(ms,s)=>{await delay(ms,undefined,{signal:s});},transport:{
    describe:async arn=>{const r=await sfn.send(new DescribeStateMachineCommand({stateMachineArn:arn}),{abortSignal:bounded});
     return {arn:r.stateMachineArn??'',definition:r.definition??'',type:r.type??'',status:r.status??''};},
    start:async request=>{const r=await sfn.send(new StartExecutionCommand(request),{abortSignal:bounded});return{executionArn:r.executionArn??''};}},
   diagnosticPhase:value=>{phase=value;}});
  return handler(packet.event,packet.context,bounded);
 });}catch(error){throw classifiedAdaptiveLaunchFailure(phase,error);}finally{raw.destroy();s3Raw.destroy();sfnRaw.destroy();}
}
