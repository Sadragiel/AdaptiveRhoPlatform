import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveCompletionBinding,adaptiveScientificInputDigest} from './adaptive-scientific-completion.js';
import {parseScientificBoundWorkV2} from './scientific-work-contract-v2.js';
import {parseAdaptiveControllerScope} from './adaptive-controller-scope.js';
import {parseAdaptiveGatewayScope} from './adaptive-gateway-host.js';
import {parseAdaptiveWatchdogScope} from './adaptive-watchdog-host.js';
import {parseAdaptiveScientificLineage,type AdaptiveScientificSourceOptions} from './adaptive-scientific-lineage.js';
import type {prepareAdaptiveScientificCampaign} from './adaptive-scientific-preparation.js';

type Prepared=Awaited<ReturnType<typeof prepareAdaptiveScientificCampaign>>;
const encode=(v:unknown)=>JSON.stringify(v),hash=(v:string)=>contentHash(Buffer.from(v));
const legacyRegistryVersion='14B.adaptive-runtime-binding.1',inlineRegistryVersion='14B.adaptive-runtime-binding.2';
export type AdaptiveRuntimeRegistryVersion=typeof legacyRegistryVersion|typeof inlineRegistryVersion;
const inlinePackageBytes=64_000,inlineRecordBytes=96_000;
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))throw Error('invalid runtime package fields');};
const files=['lineage.json','source.json','create-request.json','initial-session.json','admission-intent.json','controller-scope.json','gateway-scope.json','watchdog-scope.json','controller-workflow.json','finalization-scope.json'];
export interface AdaptiveRuntimePackage {schemaVersion:'14B.adaptive-runtime-package.1';prepared:Prepared;bindingRaw:string;work:string;options:AdaptiveScientificSourceOptions;completionFunctionArn:string}
export function tokenFreeAdaptiveWork(body:string){const w=parseScientificBoundWorkV2(body,'execution');return encode({...w,callback_token_hash:w.callbackTokenHash});}
export function parseAdaptiveRuntimePackage(raw:string){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>20*1048576)throw Error('runtime package oversized');const p=JSON.parse(raw) as AdaptiveRuntimePackage;
 exact(p,['schemaVersion','prepared','bindingRaw','work','options','completionFunctionArn']);exact(p.prepared,['artifacts','manifest']);exact(p.prepared.artifacts,files);
 if(p.schemaVersion!=='14B.adaptive-runtime-package.1'||encode(p)!==raw||p.work!==tokenFreeAdaptiveWork(p.work)||Object.hasOwn(JSON.parse(p.work),'task_token'))throw Error('noncanonical or secret-bearing runtime package');
 const b=parseAdaptiveCompletionBinding(p.bindingRaw),m=JSON.parse(p.prepared.manifest),a=p.prepared.artifacts;
 exact(m.inventory,files);
 for(const name of files){const text=a[name as keyof typeof a],entry=m.inventory[name];exact(entry,['sha256','bytes']);
  if(typeof text!=='string'||hash(text)!==entry.sha256||Buffer.byteLength(text)!==entry.bytes)throw Error('runtime package inventory mismatch');}
 const controller=parseAdaptiveControllerScope(Buffer.from(a['controller-scope.json']),m.controllerHash),gateway=parseAdaptiveGatewayScope(Buffer.from(a['gateway-scope.json']),m.gatewayHash),
  watchdog=parseAdaptiveWatchdogScope(Buffer.from(a['watchdog-scope.json']),m.watchdogHash),lineage=parseAdaptiveScientificLineage(Buffer.from(a['lineage.json']),b.lineageHash,Buffer.from(a['source.json'])),intent=JSON.parse(a['admission-intent.json']);
 const account=controller.runtime.cluster.split(':')[4];exact(p.options,['policy','codeRevision','settings']);
 if(m.schemaVersion!=='14B.adaptive-preparation.1'||m.funded!==false||m.launchAuthorized!==false||m.requiresFreshFinancialApproval!==true||
  m.campaign!==b.adaptiveCampaign||m.parentCampaign!==b.parentCampaign||m.parentDigest!==b.parentDigest||m.initialSessionHash!==b.initialSessionHash||m.intentHash!==b.grantHash||
  hash(a['admission-intent.json'])!==b.grantHash||hash(a['initial-session.json'])!==b.initialSessionHash||adaptiveScientificInputDigest(p.work)!==b.inputDigest||
  lineage.campaign!==b.parentCampaign||lineage.campaignDigest!==b.parentDigest||lineage.campaignRevision!==b.parentRevision||lineage.campaignConfigurationHash!==b.configurationHash||
  controller.grantHash!==b.grantHash||controller.campaign!==b.adaptiveCampaign||controller.initialSessionHash!==b.initialSessionHash||controller.deadline!==b.deadline||
  hash(encode(controller.runtime))!==b.runtimeHash||controller.runtimeInventoryHash!==b.runtimeInventoryHash||controller.sourceBundleHash!==lineage.sourceBundleHash||
  gateway.campaign!==b.adaptiveCampaign||gateway.grantHash!==b.grantHash||hash(encode(gateway.identity.runtime))!==b.runtimeHash||
  !watchdog.campaigns.some(c=>c.campaign===b.adaptiveCampaign&&c.grantHash===b.grantHash&&c.initialSessionHash===b.initialSessionHash&&hash(encode(c.runtime))===b.runtimeHash)||
  p.options.policy!==lineage.policy||p.options.codeRevision!==lineage.codeRevision||encode(p.options.settings)!==encode(JSON.parse(a['source.json']).settings)||
  hash(encode(intent.specification.runtime))!==b.runtimeHash||intent.parentDigest!==b.parentDigest||intent.funded!==false||intent.launchAuthorized!==false||
  typeof p.completionFunctionArn!=='string'||!new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-completion:[1-9][0-9]*$`).test(p.completionFunctionArn)||/[\r\n]/.test(p.completionFunctionArn))throw Error('runtime package binding mismatch');
 return {package:p,binding:b,manifest:m,controller,gateway,watchdog,lineage};
}
export interface AdaptiveRegistryObjects {read(key:string,version:string,signal:AbortSignal):Promise<Uint8Array>;putIfAbsent(key:string,bytes:Uint8Array,signal:AbortSignal):Promise<string>}
/** Archive the exact package in the same transaction as the disarmed grant.
 * The canonical item is well below DynamoDB's 400 KiB item limit. */
export function adaptiveInlineRuntimeRegistryRow(raw:string,admissionHash:string){
 const bytes=Buffer.byteLength(raw);
 if(bytes<1||bytes>inlinePackageBytes||!/^sha256:[a-f0-9]{64}$/.test(admissionHash))throw Error('inline registry package outside bound');
 const {binding:b,package:p}=parseAdaptiveRuntimePackage(raw);
 const canonical=encode({schemaVersion:inlineRegistryVersion,parentCampaign:b.parentCampaign,adaptiveCampaign:b.adaptiveCampaign,
  packageHash:hash(raw),bytes,admissionHash,bindingHash:hash(p.bindingRaw),packageRaw:raw});
 if(Buffer.byteLength(canonical)>inlineRecordBytes)throw Error('inline registry record outside bound');
 return {pk:`SCIENTIFIC_CAMPAIGN#${b.parentCampaign}`,sk:'RUNTIME_BINDING',version:inlineRegistryVersion,canonical,digest:hash(canonical)};
}
/** Trusted admission host ONLY may publish+register; readers select a parent ID
 * from a separately deployed allowlist, never an event-supplied S3 path. No grant
 * activation, session mutation, money, callback token persistence or task start. */
export class AdaptiveRuntimeRegistry {
 constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string,private readonly objects:AdaptiveRegistryObjects){if(!table)throw Error('registry table required');}
 private key(parent:string){if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(parent)||/[\r\n]/.test(parent))throw Error('invalid registry parent');return{pk:`SCIENTIFIC_CAMPAIGN#${parent}`,sk:'RUNTIME_BINDING'};}
 private async get(key:{pk:string;sk:string},signal:AbortSignal){signal.throwIfAborted();return(await this.db.send(new GetCommand({TableName:this.table,Key:key,ConsistentRead:true}),{abortSignal:signal})).Item;}
 private async anchors(parsed:ReturnType<typeof parseAdaptiveRuntimePackage>,signal:AbortSignal){const {package:p,binding:b,manifest:m,controller}=parsed,pk=this.key(b.parentCampaign).pk,ak=`ADAPTIVE_CAMPAIGN#${b.adaptiveCampaign}`,
  admission=await this.get({pk:ak,sk:'ADMISSION'},signal),grant=await this.get({pk:ak,sk:'GRANT'},signal),bound=await this.get({pk,sk:'ADAPTIVE_BINDING'},signal);
  if(!admission||admission.version!=='14B.adaptive-funded-admission.1'||typeof admission.canonical!=='string'||Buffer.byteLength(admission.canonical)>32768||hash(admission.canonical)!==admission.digest||
   !grant||grant.grant_hash!==b.grantHash||grant.initial_session_hash!==b.initialSessionHash||grant.admission_hash!==admission.digest||grant.funded!==true||typeof grant.cancelled!=='boolean'||
   grant.parent_binding_hash!==hash(p.bindingRaw)||grant.controller_scope_hash!==m.controllerHash||grant.controller_execution_arn!==controller.executionArn||
   grant.gateway_scope_hash!==m.gatewayHash||grant.watchdog_scope_hash!==m.watchdogHash||grant.runtime_hash!==b.runtimeHash||grant.deadline!==b.deadline||
   grant.maximum_progress_samples!==controller.maximumSamples||grant.progress_interval_ms!==controller.progressIntervalMilliseconds||
   !bound||bound.version!==b.schemaVersion||bound.canonical!==p.bindingRaw||bound.digest!==hash(p.bindingRaw)||typeof bound.enabled!=='boolean')throw Error('runtime registry admission anchors absent/corrupt');
  const a=JSON.parse(admission.canonical);
  if(a.schemaVersion!==admission.version||a.funded!==true||a.launchAuthorized!==false||a.parentCampaign!==b.parentCampaign||a.adaptiveCampaign!==b.adaptiveCampaign||
   a.grantHash!==b.grantHash||a.initialSessionHash!==b.initialSessionHash||a.preparationHash!==hash(p.prepared.manifest)||a.bindingHash!==hash(p.bindingRaw))throw Error('runtime registry outside funded preparation');
  return{admission,grant,bound};
 }
 async load(parent:string,signal:AbortSignal):Promise<ReturnType<typeof parseAdaptiveRuntimePackage>&
  {registryVersion:AdaptiveRuntimeRegistryVersion;registryHash:string;packageHash:string}>{
  const key=this.key(parent),row=await this.get(key,signal);if(!row)throw Error('runtime registry absent');
  if(row.version===inlineRegistryVersion){
   if(typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>inlineRecordBytes||hash(row.canonical)!==row.digest)
    throw Error('inline runtime registry corrupt');
   const r=JSON.parse(row.canonical);
   exact(r,['schemaVersion','parentCampaign','adaptiveCampaign','packageHash','bytes','admissionHash','bindingHash','packageRaw']);
   if(r.schemaVersion!==inlineRegistryVersion||r.parentCampaign!==parent||typeof r.packageRaw!=='string'||
    !Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>inlinePackageBytes||Buffer.byteLength(r.packageRaw)!==r.bytes||
    hash(r.packageRaw)!==r.packageHash)throw Error('inline runtime registry package changed');
   const parsed=parseAdaptiveRuntimePackage(r.packageRaw),anchors=await this.anchors(parsed,signal);
   if(parsed.binding.parentCampaign!==parent||parsed.binding.adaptiveCampaign!==r.adaptiveCampaign||
    anchors.admission.digest!==r.admissionHash||anchors.bound.digest!==r.bindingHash)throw Error('inline runtime registry identity changed');
   const fresh=await this.get(key,signal);
   if(!fresh||fresh.version!==row.version||fresh.canonical!==row.canonical||fresh.digest!==row.digest)throw Error('runtime registry replaced during load');
   return {...parsed,registryVersion:inlineRegistryVersion,registryHash:row.digest as string,packageHash:r.packageHash as string};
  }
  if(row.version!==legacyRegistryVersion||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>8192||hash(row.canonical)!==row.digest)throw Error('runtime registry corrupt');
  const r=JSON.parse(row.canonical);exact(r,['schemaVersion','parentCampaign','adaptiveCampaign','packageHash','key','version','bytes','admissionHash','bindingHash']);
  if(r.schemaVersion!==row.version||r.parentCampaign!==parent||typeof r.adaptiveCampaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.adaptiveCampaign)||/[\r\n]/.test(r.adaptiveCampaign)||
   typeof r.packageHash!=='string'||r.packageHash.length!==71||!/^sha256:[a-f0-9]{64}$/.test(r.packageHash)||r.key!==`adaptive/${r.adaptiveCampaign}/configuration/${r.packageHash.slice(7)}.json`||
   typeof r.version!=='string'||!r.version||r.version==='null'||r.version.length>1024||/[\x00-\x1f\x7f]/.test(r.version)||!Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>20*1048576)throw Error('runtime registry locator outside bound');
  const bytes=Buffer.from(await this.objects.read(r.key,r.version,signal));if(bytes.length!==r.bytes||contentHash(bytes)!==r.packageHash)throw Error('runtime package bytes changed');
  const parsed=parseAdaptiveRuntimePackage(bytes.toString()),anchors=await this.anchors(parsed,signal);
  if(parsed.binding.parentCampaign!==parent||parsed.binding.adaptiveCampaign!==r.adaptiveCampaign||anchors.admission.digest!==r.admissionHash||anchors.bound.digest!==r.bindingHash)throw Error('runtime registry identity changed');
  const fresh=await this.get(key,signal);if(fresh?.canonical!==row.canonical||fresh?.digest!==row.digest)throw Error('runtime registry replaced during load');
  return {...parsed,registryVersion:legacyRegistryVersion,registryHash:row.digest as string,packageHash:r.packageHash as string};
 }
 /** Absence alone permits pre-adaptive watchdog service. Denied, corrupt or
  * disappearing bindings are errors, never a fallback to an empty inventory. */
 async loadOptional(parent:string,signal:AbortSignal){
  if(!await this.get(this.key(parent),signal))return null;
  return this.load(parent,signal);
 }
 async publishAndRegister(raw:string,signal:AbortSignal,now:number){
  const parsed=parseAdaptiveRuntimePackage(raw),{binding:b,package:p}=parsed,anchors=await this.anchors(parsed,signal);
  if(!Number.isSafeInteger(now)||now<0||now>=b.deadline||anchors.grant.cancelled||anchors.grant.adaptive_launch_enabled!==false||anchors.bound.enabled!==true)
   throw Error('registry publication requires live disarmed admission');
  const key=this.key(b.parentCampaign),old=await this.get(key,signal);if(old){const current=await this.load(b.parentCampaign,signal);if(current.packageHash!==hash(raw))throw Error('runtime registry conflict');return current;}
  const packageHash=hash(raw),objectKey=`adaptive/${b.adaptiveCampaign}/configuration/${packageHash.slice(7)}.json`,bytes=Buffer.from(raw);
  const version=await this.objects.putIfAbsent(objectKey,bytes,signal);if(!version||version==='null'||version.length>1024||/[\x00-\x1f\x7f]/.test(version)||
   !Buffer.from(await this.objects.read(objectKey,version,signal)).equals(bytes))throw Error('runtime package publication unconfirmed');
  const canonical=encode({schemaVersion:'14B.adaptive-runtime-binding.1',parentCampaign:b.parentCampaign,adaptiveCampaign:b.adaptiveCampaign,packageHash,key:objectKey,version,bytes:bytes.length,
   admissionHash:anchors.admission.digest,bindingHash:hash(p.bindingRaw)}),ak=`ADAPTIVE_CAMPAIGN#${b.adaptiveCampaign}`;
  const check=(Key:{pk:string;sk:string},fields:Record<string,unknown>)=>({ConditionCheck:{TableName:this.table,Key,ConditionExpression:Object.keys(fields).map((_,i)=>`#k${i} = :v${i}`).join(' AND '),
   ExpressionAttributeNames:Object.fromEntries(Object.keys(fields).map((k,i)=>[`#k${i}`,k])),ExpressionAttributeValues:Object.fromEntries(Object.values(fields).map((v,i)=>[`:v${i}`,v]))}});
  if(await this.db.config.maxAttempts()!==1)throw Error('registry retries forbidden');signal.throwIfAborted();
  try{await this.db.send(new TransactWriteCommand({TransactItems:[
   check({pk:ak,sk:'ADMISSION'},{version:anchors.admission.version,canonical:anchors.admission.canonical,digest:anchors.admission.digest}),
   check({pk:ak,sk:'GRANT'},{grant_hash:b.grantHash,admission_hash:anchors.admission.digest,funded:true,cancelled:false,adaptive_launch_enabled:false,parent_binding_hash:hash(p.bindingRaw),initial_session_hash:b.initialSessionHash}),
   check({pk:key.pk,sk:'STATE'},{digest:b.parentDigest,revision:b.parentRevision}),check({pk:ak,sk:'SESSION'},{digest:b.initialSessionHash,revision:0,initial_digest:b.initialSessionHash,grant_hash:b.grantHash}),
   check({pk:key.pk,sk:'ADAPTIVE_BINDING'},{canonical:p.bindingRaw,digest:hash(p.bindingRaw),enabled:true}),
   {Put:{TableName:this.table,Item:{...key,version:'14B.adaptive-runtime-binding.1',canonical,digest:hash(canonical)},ConditionExpression:'attribute_not_exists(pk)'}}]}),{abortSignal:signal});}
  catch(e){if(/AccessDenied|Unauthorized/.test((e as Error).name)||signal.aborted)throw e;
   const stored=await this.get(key,signal);if(stored?.canonical!==canonical||stored?.digest!==hash(canonical))throw e;}
  return this.load(b.parentCampaign,signal);
 }
}
