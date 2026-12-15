import {GetCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import {parseScientificBoundWorkV2,parseScientificWorkV2,parseStageArtifactV2,type StageArtifactV2} from './scientific-work-contract-v2.js';
import {parseStageManifestV2} from './scientific-stage-inputs-v2.js';
import {publishScientificResultV2,type ScientificPublicationPortsV2} from './scientific-result-publisher-v2.js';
import {reduceAdaptiveScientificExecution,type inspectAdaptiveScientificExecution} from './adaptive-scientific-finalization.js';
import type {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveRuntimeRegistryVersion} from './adaptive-runtime-registry.js';

type Receipt=Awaited<ReturnType<typeof inspectAdaptiveScientificExecution>>;
type Writes=NonNullable<TransactWriteCommandInput['TransactItems']>;
const encode=(v:unknown)=>JSON.stringify(v),hash=(s:string)=>contentHash(Buffer.from(s));
const isHash=(s:unknown):s is string=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
const integer=(n:unknown):n is number=>Number.isSafeInteger(n)&&(n as number)>=0;
const bindingVersion='14B.adaptive-parent-binding.1',pairVersion='14B.adaptive-stage-pair.1';

/** Installed ONLY by a future separately approved atomic admission operation.
 * There is deliberately no binding/grant/funding writer in this module. */
export interface AdaptiveCompletionBinding {
 schemaVersion:'14B.adaptive-parent-binding.1';parentCampaign:string;configurationHash:string;
 parentDigest:string;parentRevision:number;adaptiveCampaign:string;grantHash:string;initialSessionHash:string;
 lineageHash:string;runtimeHash:string;runtimeInventoryHash:string;validatorSourceHash:string;inputDigest:string;
 workflowExecutionArn:string;producerImageDigest:string;deadline:number;executionEnvironment:'local-simulation'|'aws';
}
export function adaptiveScientificInputDigest(body:string):string {
 const w=parseScientificBoundWorkV2(body,'execution');
 return hash(encode({protocol:bindingVersion,...w,callbackTokenHash:w.callbackTokenHash}));
}
export function parseAdaptiveCompletionBinding(raw:string):Readonly<AdaptiveCompletionBinding> {
 if(typeof raw!=='string'||Buffer.byteLength(raw)>16384)throw Error('adaptive completion binding oversized');
 const b=JSON.parse(raw) as AdaptiveCompletionBinding;
 const keys=['schemaVersion','parentCampaign','configurationHash','parentDigest','parentRevision','adaptiveCampaign','grantHash','initialSessionHash',
  'lineageHash','runtimeHash','runtimeInventoryHash','validatorSourceHash','inputDigest','workflowExecutionArn','producerImageDigest','deadline','executionEnvironment'];
 if(!b||Array.isArray(b)||Object.keys(b).sort().join('|')!==keys.sort().join('|')||b.schemaVersion!==bindingVersion||
  typeof b.parentCampaign!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(b.parentCampaign)||/[\r\n]/.test(b.parentCampaign)||
  typeof b.adaptiveCampaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(b.adaptiveCampaign)||/[\r\n]/.test(b.adaptiveCampaign)||b.parentCampaign===b.adaptiveCampaign||
  !integer(b.parentRevision)||!integer(b.deadline)||b.deadline<1||
  [b.configurationHash,b.parentDigest,b.grantHash,b.initialSessionHash,b.lineageHash,b.runtimeHash,b.runtimeInventoryHash,b.validatorSourceHash,b.inputDigest,b.producerImageDigest].some(v=>!isHash(v))||
  typeof b.workflowExecutionArn!=='string'||!/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}$/.test(b.workflowExecutionArn)||/[\r\n]/.test(b.workflowExecutionArn)||
  !['local-simulation','aws'].includes(b.executionEnvironment))throw Error('invalid adaptive completion binding');
 return Object.freeze(b);
}
function boundReceipt(body:string,receipt:Receipt,b:Readonly<AdaptiveCompletionBinding>) {
 const reduction=reduceAdaptiveScientificExecution(receipt); // private in-process provenance, not parsed worker JSON
 const e=JSON.parse(receipt.canonical),w=parseScientificBoundWorkV2(body,'execution');
 if(w.experiment_id!==b.parentCampaign||w.configuration_hash!==b.configurationHash||adaptiveScientificInputDigest(body)!==b.inputDigest||
  e.lineage.campaign!==b.parentCampaign||e.lineage.campaignConfigurationHash!==b.configurationHash||e.lineage.campaignRevision!==b.parentRevision||
  receipt.parentDigest!==b.parentDigest||e.lineage.campaignDigest!==b.parentDigest||e.lineage.deadline<b.deadline||
  e.adaptiveCampaign!==b.adaptiveCampaign||e.initialSessionHash!==b.initialSessionHash||e.lineageHash!==b.lineageHash||e.runtimeHash!==b.runtimeHash||
  e.runtimeInventoryHash!==b.runtimeInventoryHash||e.validatorSourceHash!==b.validatorSourceHash||e.executionEnvironment!==b.executionEnvironment||
  encode(e.lineage.dependencies)!==encode(w.dependencies)||e.report.sessionHash!==receipt.sessionDigest||e.report.status!=='completed'||e.report.activeReservations!==0)
  throw Error('adaptive completion proof outside binding');
 return {reduction,execution:e,work:w};
}
export interface AdaptiveStagePair {execution:StageArtifactV2;reduction:StageArtifactV2}
/** Immutable object publication only; no acceptance/callback/launch. Partial or
 * uncertain publication is retained. Never blindly republish on failure. */
export async function publishAdaptiveScientificPair(body:string,receipt:Receipt,bindingRaw:string,
 ports:ScientificPublicationPortsV2,signal:AbortSignal):Promise<Readonly<AdaptiveStagePair>> {
 signal.throwIfAborted();const b=parseAdaptiveCompletionBinding(bindingRaw),proof=boundReceipt(body,receipt,b);
 const execution=await publishScientificResultV2(body,'execution',b.producerImageDigest,
  [{path:'manifest.json',bytes:Buffer.from(receipt.canonical)}],ports,signal);
 const reductionBody=encode({...proof.work,task_class:'reduction',dependencies:[...proof.work.dependencies,execution],callback_token_hash:proof.work.callbackTokenHash});
 const reduction=await publishScientificResultV2(reductionBody,'reduction',b.producerImageDigest,
  [{path:'result.json',bytes:Buffer.from(proof.reduction.canonical)}],ports,signal);
 return Object.freeze({execution,reduction});
}
interface CompletionPorts {
 parent:Pick<ScientificCampaignStoreV2,'inspect'>;sessions:Pick<AdaptiveSessionStore,'inspect'>;
 read(key:string,version:string,signal:AbortSignal):Promise<Uint8Array>;
}
/** Trusted controller-only adapter. Requires a funded, explicitly opted-in parent
 * binding; does not create grants, debit money, release slots or start tasks.
 * Parent and session readers MUST be the existing validating stores in production.
 * Shared stage/callback keys exclude legacy completion. maxAttempts MUST be one. */
export class AdaptiveScientificCompletionStore {
 private readonly binding:Readonly<AdaptiveCompletionBinding>;
 constructor(private readonly client:DynamoDBDocumentClient,private readonly table:string,private readonly bindingRaw:string,
  private readonly ports:CompletionPorts,private readonly clock=()=>Math.floor(Date.now()/1000)) {
  this.binding=parseAdaptiveCompletionBinding(bindingRaw);if(!table)throw Error('completion table required');
 }
 private key(sk:string){return {pk:`SCIENTIFIC_CAMPAIGN#${this.binding.parentCampaign}`,sk};}
 private adaptiveKey(sk:string){return {pk:`ADAPTIVE_CAMPAIGN#${this.binding.adaptiveCampaign}`,sk};}
 private async get(key:{pk:string;sk:string},signal:AbortSignal){signal.throwIfAborted();return (await this.client.send(new GetCommand({TableName:this.table,Key:key,ConsistentRead:true}),{abortSignal:signal})).Item;}
 private check(key:{pk:string;sk:string},fields:Record<string,unknown>):Writes[number]{
  const entries=Object.entries(fields);return {ConditionCheck:{TableName:this.table,Key:key,
   ConditionExpression:entries.map((_,i)=>`#f${i} = :f${i}`).join(' AND '),
   ExpressionAttributeNames:Object.fromEntries(entries.map(([k],i)=>[`#f${i}`,k])),ExpressionAttributeValues:Object.fromEntries(entries.map(([,v],i)=>[`:f${i}`,v]))}};
 }
 private put(sk:string,version:string,canonical:string,extra:Record<string,unknown>={}):Writes[number]{return {Put:{TableName:this.table,
  Item:{...this.key(sk),version,canonical,digest:hash(canonical),...extra},ConditionExpression:'attribute_not_exists(pk)'}};}
 private async write(items:Writes,signal:AbortSignal){signal.throwIfAborted();if(await this.client.config.maxAttempts()!==1)throw Error('completion retries must be disabled');
  signal.throwIfAborted();await this.client.send(new TransactWriteCommand({TransactItems:items}),{abortSignal:signal});}
 private time(floor:number){const now=this.clock();if(!integer(now)||now<floor||now>=this.binding.deadline)throw Error('adaptive completion expired/clock regressed');return now;}
 private async guards(body:string,sessionHash:string,signal:AbortSignal):Promise<Writes>{
  const b=this.binding,w=parseScientificBoundWorkV2(body,'execution'),start=this.time(0);
  if(w.experiment_id!==b.parentCampaign||w.configuration_hash!==b.configurationHash||adaptiveScientificInputDigest(body)!==b.inputDigest)throw Error('completion input binding mismatch');
  const bound=await this.get(this.key('ADAPTIVE_BINDING'),signal);
  if(!bound||bound.version!==bindingVersion||bound.canonical!==this.bindingRaw||bound.digest!==hash(this.bindingRaw)||bound.enabled!==true)throw Error('adaptive parent opt-in absent');
  const parent=await this.ports.parent.inspect(b.parentCampaign),session=await this.ports.sessions.inspect(b.adaptiveCampaign,signal);
  if(parent.digest!==b.parentDigest||parent.revision!==b.parentRevision||hash(parent.canonical)!==parent.digest||parent.registration.campaignId!==b.parentCampaign||
   parent.registration.configurationHash!==b.configurationHash||parent.state.cancelled||parent.state.deadline<b.deadline||
   !Array.isArray(parent.state.attempts)||parent.state.attempts.some(a=>!a.stopped||a.stage==='execution'||a.stage==='reduction')||
   session.digest!==sessionHash||hash(session.canonical)!==session.digest||session.initialDigest!==b.initialSessionHash||session.summary.active!==0||
   session.summary.id!==b.adaptiveCampaign||session.summary.deadline!==b.deadline||JSON.parse(session.canonical).Cancelled)
   throw Error('adaptive completion parent/session changed or legacy execution present');
  const g=await this.get(this.adaptiveKey('GRANT'),signal),s=session.summary;
  const grantFields={grant_hash:b.grantHash,initial_session_hash:b.initialSessionHash,funded:true,cancelled:false,maximum_micro_usd:s.budget,
   per_start_micro_usd:s.perStart,maximum_starts:s.maxStarts,maximum_workers:s.maxWorkers,deadline:b.deadline,runtime_hash:b.runtimeHash,parent_binding_hash:hash(this.bindingRaw)};
  if(!g||Object.entries(grantFields).some(([k,v])=>g[k]!==v))throw Error('adaptive completion funding/binding changed');
  const workflow=encode({campaignId:b.parentCampaign,configurationHash:b.configurationHash,executionArn:b.workflowExecutionArn}),wf=await this.get(this.key('WORKFLOW'),signal);
  if(!wf||wf.version!=='14B.scientific-workflow.2'||wf.canonical!==workflow||wf.digest!==hash(workflow))throw Error('adaptive parent workflow mismatch');
  const checks:Writes=[this.check(this.key('ADAPTIVE_BINDING'),{version:bindingVersion,canonical:this.bindingRaw,digest:hash(this.bindingRaw),enabled:true}),
   this.check(this.key('STATE'),{version:'14B.campaign-store.2',revision:parent.revision,digest:parent.digest,canonical:parent.canonical}),
   this.check(this.adaptiveKey('SESSION'),{version:'14B.adaptive-store.1',digest:session.digest,initial_digest:session.initialDigest,grant_hash:b.grantHash,revision:s.revision,canonical:session.canonical}),
   this.check(this.adaptiveKey('GRANT'),grantFields),this.check(this.key('WORKFLOW'),{version:'14B.scientific-workflow.2',canonical:workflow,digest:hash(workflow)}),
   this.check({pk:`ADMISSION#${b.parentCampaign}`,sk:'STATE'},{kind:'SCIENTIFIC_CAMPAIGN_V2',registration_hash:hash(encode(parent.registration))})];
  for(const ref of w.dependencies){
   const row=await this.get(this.key(`STAGE_RESULT#${ref.stage}`),signal);
   if(!row||row.version!=='14B.stage-result.2'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>16384||hash(row.canonical)!==row.digest||
    row.artifact_canonical!==encode(ref))throw Error('accepted adaptive ancestor changed');
   const value=JSON.parse(row.canonical);
   if(encode(value.artifact)!==encode(ref)||!isHash(value.inputDigest)||!isHash(value.validatorHash))throw Error('adaptive ancestor receipt corrupt');
   checks.push(this.check(this.key(`STAGE_RESULT#${ref.stage}`),{version:row.version,canonical:row.canonical,digest:row.digest,artifact_canonical:row.artifact_canonical}));
  }
  this.time(Math.max(start,JSON.parse(session.canonical).LastObservedUnixSeconds));signal.throwIfAborted();return checks;
 }
 private pair(pair:AdaptiveStagePair):Readonly<AdaptiveStagePair>{const b=this.binding;
  if(!pair||Object.keys(pair).sort().join('|')!=='execution|reduction')throw Error('invalid adaptive stage pair');
  return Object.freeze({execution:parseStageArtifactV2(pair.execution,b.parentCampaign,b.configurationHash,'execution'),
   reduction:parseStageArtifactV2(pair.reduction,b.parentCampaign,b.configurationHash,'reduction')});}
 private completion(receipt:Receipt,pair:Readonly<AdaptiveStagePair>){return encode({schemaVersion:pairVersion,bindingHash:hash(this.bindingRaw),
  executionHash:receipt.sha256,reductionHash:reduceAdaptiveScientificExecution(receipt).sha256,sessionHash:receipt.sessionDigest,pair});}
 private stageCanonical(artifact:StageArtifactV2,completionHash:string){return encode({artifact,attempt:null,protocol:pairVersion,completionHash,
  inputDigest:this.binding.inputDigest,validatorHash:this.binding.validatorSourceHash});}
 private async inspectPair(expected:string|undefined,signal:AbortSignal){
  const row=await this.get(this.key('ADAPTIVE_COMPLETION'),signal);
  if(!row){if(expected)throw Error('adaptive completion absent');return null;}
  if(row.version!==pairVersion||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>16384||hash(row.canonical)!==row.digest||
   (expected!==undefined&&row.canonical!==expected))throw Error('adaptive completion conflict/corrupt');
  const v=JSON.parse(row.canonical);
  if(!v||Object.keys(v).sort().join('|')!==['schemaVersion','bindingHash','executionHash','reductionHash','sessionHash','pair'].sort().join('|')||
   v.schemaVersion!==pairVersion||v.bindingHash!==hash(this.bindingRaw)||[v.executionHash,v.reductionHash,v.sessionHash].some(h=>!isHash(h)))throw Error('adaptive completion binding corrupt');
  const pair=this.pair(v.pair),checks:Writes=[this.check(this.key('ADAPTIVE_COMPLETION'),{version:pairVersion,canonical:row.canonical,digest:row.digest})];
  for(const artifact of [pair.execution,pair.reduction]){
   const canonical=this.stageCanonical(artifact,row.digest),r=await this.get(this.key(`STAGE_RESULT#${artifact.stage}`),signal);
   if(!r||r.version!=='14B.stage-result.2'||r.canonical!==canonical||r.digest!==hash(canonical)||r.artifact_canonical!==encode(artifact))throw Error('partial/corrupt adaptive stage pair');
   checks.push(this.check(this.key(`STAGE_RESULT#${artifact.stage}`),{version:r.version,canonical,digest:r.digest,artifact_canonical:encode(artifact)}));
  }
  return {canonical:row.canonical as string,digest:row.digest as string,sessionHash:v.sessionHash as string,pair,checks};
 }
 /** Point-in-time read only; never authorizes a callback send, even after lost ACK. */
 async inspect(signal:AbortSignal){const result=await this.inspectPair(undefined,signal);return result&&{canonical:result.canonical,digest:result.digest,pair:result.pair};}
 /** Read-only workflow tail. The installed host supplies the bound input; an
  * untrusted callback is not evidence that either stage was durably accepted. */
 async verifyWorkflowResult(body:string,output:unknown,executionArn:string,signal:AbortSignal){
  const b=this.binding,v=output as any;
  if(!v||Array.isArray(v)||Object.keys(v).sort().join('|')!==['schemaVersion','experimentId','configurationHash','execution','reduction','completionHash'].sort().join('|')||
   v.schemaVersion!=='14B.adaptive-completion.1'||v.experimentId!==b.parentCampaign||v.configurationHash!==b.configurationHash||executionArn!==b.workflowExecutionArn)
   throw Error('unbound adaptive workflow completion');
  const pair=this.pair({execution:v.execution,reduction:v.reduction}),accepted=await this.inspectPair(undefined,signal);
  if(!accepted||v.completionHash!==accepted.digest||encode(pair)!==encode(accepted.pair))throw Error('callback is not the accepted adaptive pair');
  await this.guards(body,accepted.sessionHash,signal);
  return Object.freeze({schemaVersion:'14B.adaptive-parent-tail.1' as const,verified:true as const,completionHash:accepted.digest});
 }
 /** One acknowledged intent owns one host attempt (including publication).
  * Lost ACK or a crash consumes the attempt; never take over by reading owner. */
 async claimHostInvocation(body:string,owner:string,functionArn:string,registryHash:string,signal:AbortSignal,
  registryVersion:AdaptiveRuntimeRegistryVersion='14B.adaptive-runtime-binding.1'){
  if(typeof owner!=='string'||owner.length!==36||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner)||!isHash(registryHash)||
   typeof functionArn!=='string'||!new RegExp(`^arn:aws:lambda:us-east-1:${this.binding.workflowExecutionArn.split(':')[4]}:function:adaptive-rho-dev-adaptive-completion:[1-9][0-9]*$`).test(functionArn)||/[\r\n]/.test(functionArn))
   throw Error('unbound completion host invocation');
  if(!['14B.adaptive-runtime-binding.1','14B.adaptive-runtime-binding.2'].includes(registryVersion))
   throw Error('unbound completion registry version');
  parseScientificWorkV2(body,'execution');
  const session=await this.ports.sessions.inspect(this.binding.adaptiveCampaign,signal),checks=await this.guards(body,session.digest,signal);
  const canonical=encode({schemaVersion:'14B.adaptive-completion-host-intent.1',owner,functionArn,registryHash,bindingHash:hash(this.bindingRaw),inputDigest:this.binding.inputDigest});
  await this.write([...checks,this.check(this.key('RUNTIME_BINDING'),{version:registryVersion,digest:registryHash}),
   {ConditionCheck:{TableName:this.table,Key:this.key('CALLBACK_INTENT#execution'),ConditionExpression:'attribute_not_exists(pk)'}},
   this.put('ADAPTIVE_COMPLETION_HOST','14B.adaptive-completion-host-intent.1',canonical)],signal);
  return {sessionHash:session.digest};
 }
 async accept(body:string,receipt:Receipt,proposed:AdaptiveStagePair,signal:AbortSignal){
  signal.throwIfAborted();const b=this.binding,proof=boundReceipt(body,receipt,b),pair=this.pair(proposed),canonical=this.completion(receipt,pair);
  const started=this.time(0);
  for(const [stage,path,expected,ancestors] of [
   ['execution','manifest.json',receipt.canonical,proof.work.dependencies],
   ['reduction','result.json',proof.reduction.canonical,[...proof.work.dependencies,pair.execution]],
  ] as const){
   const ref=pair[stage],manifest=parseStageManifestV2(await this.ports.read(ref.key,ref.version_id,signal),ref,b.producerImageDigest,ancestors);
   if(manifest.files.length!==1||manifest.files[0].path!==path)throw Error('adaptive completion unexpected file');
   const f=manifest.files[0],bytes=await this.ports.read(f.key,f.version_id,signal);
   if(bytes.byteLength!==f.bytes||contentHash(bytes)!==f.sha256||!Buffer.from(bytes).equals(Buffer.from(expected)))throw Error('adaptive published proof mismatch');
  }
  const checks=await this.guards(body,receipt.sessionDigest,signal);this.time(started);
  if(await this.inspectPair(undefined,signal)){await this.inspectPair(canonical,signal);return {replayed:true,completionHash:hash(canonical),pair};}
  const puts:Writes=[this.put('ADAPTIVE_COMPLETION',pairVersion,canonical)];
  for(const ref of [pair.execution,pair.reduction])puts.push(this.put(`STAGE_RESULT#${ref.stage}`,'14B.stage-result.2',this.stageCanonical(ref,hash(canonical)),{artifact_canonical:encode(ref)}));
  this.time(started);
  try{await this.write([...checks,...puts],signal);}catch(error){
   if(String((error as Error).name).includes('AccessDenied'))throw error;
   // Only read-after-uncertain-write; never a second transaction or callback send.
   try{await this.inspectPair(canonical,signal);}catch(readError){
    if(String((readError as Error).name).includes('AccessDenied'))throw readError;
    throw error;
   }
   return {replayed:true,completionHash:hash(canonical),pair};
  }
  await this.inspectPair(canonical,signal);return {replayed:false,completionHash:hash(canonical),pair};
 }
 /** Exactly one acknowledged insert grants one submission attempt. Not exactly-
  * once delivery: a crash/lost ACK strands the intent for read-only reconciliation. */
 async claimCallback(body:string,signal:AbortSignal){
  parseScientificWorkV2(body,'execution');const result=await this.inspectPair(undefined,signal);if(!result)throw Error('adaptive pair not accepted');
  const started=this.time(0),checks=await this.guards(body,result.sessionHash,signal);
  const output=encode({schemaVersion:'14B.adaptive-completion.1',experimentId:this.binding.parentCampaign,configurationHash:this.binding.configurationHash,
   execution:result.pair.execution,reduction:result.pair.reduction,completionHash:result.digest});
  const canonical=encode({protocol:pairVersion,completionHash:result.digest,inputDigest:this.binding.inputDigest,workflowExecutionArn:this.binding.workflowExecutionArn,outputHash:hash(output)});
  this.time(started);
  await this.write([...checks,...result.checks,this.put('CALLBACK_INTENT#execution','14B.scientific-callback.2',canonical)],signal);
  return Object.freeze({output,sessionHash:result.sessionHash});
 }
 async checkBeforeSend(body:string,sessionHash:string,signal:AbortSignal){await this.guards(body,sessionHash,signal);}
}

export async function sendAdaptiveScientificCallback(store:Pick<AdaptiveScientificCompletionStore,'claimCallback'|'checkBeforeSend'>,
 body:string,port:{sendSuccess(token:string,output:string,signal:AbortSignal):Promise<void>},signal:AbortSignal){
 signal.throwIfAborted();const w=parseScientificWorkV2(body,'execution'),claim=await store.claimCallback(body,signal);
 signal.throwIfAborted();await store.checkBeforeSend(body,claim.sessionHash,signal);signal.throwIfAborted();
 try{await port.sendSuccess(w.taskToken,claim.output,signal);}catch(error){
  if(String((error as Error).name).includes('AccessDenied'))throw error;
  throw Error('adaptive callback unconfirmed; inspect workflow, never resend');
 }
 return {acknowledged:true as const,output:claim.output};
}
