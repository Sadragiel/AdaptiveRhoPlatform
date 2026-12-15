import {readFile,stat} from 'node:fs/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ECSClient,DescribeTasksCommand} from '@aws-sdk/client-ecs';
import {contentHash} from './cloud-worker-contract.js';
import {validateAdaptiveRuntime} from './adaptive-task-lifecycle.js';
import type {AdaptiveGatewayIdentity,AdaptiveGatewayContext} from './adaptive-worker-auth.js';
import {adaptiveWorkerGateway} from './adaptive-worker-gateway.js';
import {AdaptiveSessionStore} from './adaptive-session-store.js';
import {DynamoAdaptiveWorkerInbox} from './adaptive-worker-inbox.js';
import {installedAdaptiveHostRuntime} from './adaptive-host-runtime.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const exact=(v:any,k:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==k.sort().join('|'))throw Error('invalid gateway scope fields');};
const hash=(v:unknown)=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
export interface AdaptiveGatewayScope {schemaVersion:'14B.adaptive-gateway-scope.1';campaign:string;grantHash:string;identity:AdaptiveGatewayIdentity;
 maximumSamples:number;progressIntervalMilliseconds:number}
export function parseAdaptiveGatewayScope(bytes:Uint8Array,expectedHash:string):AdaptiveGatewayScope {
 if(!hash(expectedHash)||bytes.byteLength>32768||contentHash(bytes)!==expectedHash)throw Error('gateway scope pin mismatch');
 const s=JSON.parse(Buffer.from(bytes).toString('utf8'));exact(s,['schemaVersion','campaign','grantHash','identity','maximumSamples','progressIntervalMilliseconds']);
 exact(s.identity,['runtime','roleId','functionAliasArn','functionVersion','urlDomain']);const r=validateAdaptiveRuntime(s.identity.runtime),account=r.cluster.split(':')[4];
 if(s.schemaVersion!=='14B.adaptive-gateway-scope.1'||typeof s.campaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s.campaign)||/[\r\n]/.test(s.campaign)||!hash(s.grantHash)||
  !/^AROA[A-Z0-9]{17}$/.test(s.identity.roleId)||s.identity.roleId.length!==21||
  s.identity.functionAliasArn!==`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`||
  typeof s.identity.functionVersion!=='string'||!/^[1-9][0-9]{0,8}$/.test(s.identity.functionVersion)||/[\r\n]/.test(s.identity.functionVersion)||
  typeof s.identity.urlDomain!=='string'||!/^[a-z0-9]{1,64}\.lambda-url\.us-east-1\.on\.aws$/.test(s.identity.urlDomain)||/[\r\n]/.test(s.identity.urlDomain)||
  !Number.isSafeInteger(s.maximumSamples)||s.maximumSamples<2||s.maximumSamples>128||
  !Number.isSafeInteger(s.progressIntervalMilliseconds)||s.progressIntervalMilliseconds<100||s.progressIntervalMilliseconds>60000)throw Error('invalid gateway scope');
 return s;
}
export function adaptiveLambdaCredentials(env:NodeJS.ProcessEnv,version:string){
 if(env.AWS_REGION!=='us-east-1'||env.AWS_LAMBDA_FUNCTION_NAME!=='adaptive-rho-dev-adaptive-gateway'||env.AWS_LAMBDA_FUNCTION_VERSION!==version||
  ['AWS_PROFILE','AWS_SHARED_CREDENTIALS_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'].some(k=>env[k]))
  throw Error('gateway requires isolated Lambda credentials');
 const c={accessKeyId:env.AWS_ACCESS_KEY_ID,secretAccessKey:env.AWS_SECRET_ACCESS_KEY,sessionToken:env.AWS_SESSION_TOKEN};
 if(Object.values(c).some(v=>typeof v!=='string'||!v||v.length>16384||/[\r\n]/.test(v)))throw Error('gateway Lambda credentials absent');
 return c as {accessKeyId:string;secretAccessKey:string;sessionToken:string};
}
/** Factory reuses the tested core. Scope/clients/credentials are host-selected,
 * never chosen by an event. Must be deployed with AWS_IAM Function URL only. */
export function boundAdaptiveGateway(scope:AdaptiveGatewayScope,ports:Parameters<typeof adaptiveWorkerGateway>[1],clock=()=>Date.now()){
 scope=structuredClone(scope); // Caller mutation must not retarget a warm host.
 const handler=adaptiveWorkerGateway(scope.identity,ports,{maximumSamples:scope.maximumSamples,progressIntervalMilliseconds:scope.progressIntervalMilliseconds},clock);
 return async(event:unknown,context:AdaptiveGatewayContext,signal:AbortSignal)=>{
  const body=(event as any)?.body;if(typeof body!=='string'||Buffer.byteLength(body)>12288||JSON.parse(body)?.campaign!==scope.campaign)throw Error('foreign gateway campaign');
  return handler(event,context,signal);
 };
}
export function composeAdaptiveGateway(scope:AdaptiveGatewayScope,db:ReturnType<typeof DynamoDBDocumentClient.from>,ecs:ECSClient,
 runtime:Awaited<ReturnType<typeof installedAdaptiveHostRuntime>>){
 const table='adaptive-rho-dev-control-metadata';
 return boundAdaptiveGateway(scope,{sessions:new AdaptiveSessionStore(db,table,runtime.controller,scope.grantHash),inbox:new DynamoAdaptiveWorkerInbox(db,table,scope.grantHash),
  describe:async(taskId,bounded)=>{const r=await ecs.send(new DescribeTasksCommand({cluster:scope.identity.runtime.cluster,tasks:[taskId],include:['TAGS']}),{abortSignal:bounded});
   if(r.failures?.length||r.tasks?.length!==1||r.tasks[0].taskArn!==taskId)throw Error('gateway task observation ambiguous');return r.tasks[0];}});
}
export async function runInstalledAdaptiveGateway(packet:any,signal:AbortSignal){
 exact(packet,['event','context','remainingMilliseconds']);exact(packet.context,['invokedFunctionArn','functionVersion']);
 if(!Number.isSafeInteger(packet.remainingMilliseconds)||packet.remainingMilliseconds<250||packet.remainingMilliseconds>15000)throw Error('invalid gateway execution budget');
 const path='/app/gateway-scope.json';if((await stat(path)).size>32768)throw Error('gateway scope oversized');
 const scope=parseAdaptiveGatewayScope(await readFile(path),process.env.ADAPTIVE_RHO_GATEWAY_SCOPE_HASH??'');
 if(packet.context.invokedFunctionArn!==scope.identity.functionAliasArn||packet.context.functionVersion!==scope.identity.functionVersion)throw Error('unbound gateway invocation');
 const credentials=adaptiveLambdaCredentials(process.env,scope.identity.functionVersion),runtime=await installedAdaptiveHostRuntime();
 const config={credentials,region:'us-east-1',maxAttempts:1,useFipsEndpoint:false,useDualstackEndpoint:false,requestHandler:{connectionTimeout:1000,requestTimeout:3000}};
 const raw=new DynamoDBClient({...config,endpoint:'https://dynamodb.us-east-1.amazonaws.com'}),ecs=new ECSClient({...config,endpoint:'https://ecs.us-east-1.amazonaws.com'});
 const db=DynamoDBDocumentClient.from(raw),table='adaptive-rho-dev-control-metadata';
 try{
  const application=composeAdaptiveGateway(scope,db,ecs,runtime);
  const result=await adaptiveBounded(signal,Math.min(3500,packet.remainingMilliseconds-100),bounded=>application(packet.event,packet.context,bounded));
  return {statusCode:200,headers:{'content-type':'application/json','cache-control':'no-store'},isBase64Encoded:false,body:JSON.stringify(result)};
 }finally{raw.destroy();ecs.destroy();}
}
