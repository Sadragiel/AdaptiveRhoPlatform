import {contentHash} from './cloud-worker-contract.js';
import {inspectScientificInputsV2,type ScientificInputPortsV2} from './scientific-stage-inputs-v2.js';
import {validatePilotStageArtifacts} from './pilot-stage-validator.js';
import {parseScientificBoundWorkV2,parseStageArtifactV2,scientificStagesV2,type StageArtifactV2} from './scientific-work-contract-v2.js';
import {parseScientificBundle,type ScientificBundle} from './scientific-worker.js';

const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==keys.sort().join('|'))throw Error('invalid adaptive lineage fields');};
const hash=(v:unknown):v is string=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const canonical=(v:any):string=>JSON.stringify(v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):
 Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):v);
export const adaptiveScientificPolicies=['random','hand_authored','neural_only','sampled_oracle','exact_oracle','multi_criteria'] as const;
export interface AdaptiveScientificSourceOptions {policy:typeof adaptiveScientificPolicies[number];codeRevision:string;settings:ScientificBundle['settings']}
export interface AdaptiveScientificLineage {
 schemaVersion:'14B.adaptive-scientific-lineage.1';campaign:string;campaignConfigurationHash:string;campaignRevision:number;campaignDigest:string;deadline:number;
 dependencies:StageArtifactV2[];policy:typeof adaptiveScientificPolicies[number];modelHash:string;contextId:string;contextHash:string;policyHash:string;
 walkConfigurationHash:string;sourceBundleHash:string;sourceExperimentId:string;codeRevision:string;
}
/** Controller appends epoch suffixes, so its initial ID must be <=32 chars.
 * Preserve the full parent ID separately; never truncate it ambiguously. */
export function adaptiveScientificSourceId(campaign:string,campaignHash:string,policy:string,walkHash:string){
 return 'as-'+contentHash(Buffer.from(JSON.stringify([campaign,campaignHash,policy,walkHash]))).slice(7,36);
}
/** Byte/provenance check, not semantic replay or an admission grant. Parent
 * completion records must already have passed the four existing validators. */
export function parseAdaptiveScientificLineage(raw:Uint8Array,pin:string,source:Uint8Array):AdaptiveScientificLineage {
 if(raw.byteLength>16384||!hash(pin)||contentHash(raw)!==pin)throw Error('adaptive lineage pin mismatch');
 const b=JSON.parse(Buffer.from(raw).toString()) as AdaptiveScientificLineage;
 exact(b,['schemaVersion','campaign','campaignConfigurationHash','campaignRevision','campaignDigest','deadline','dependencies','policy','modelHash','contextId',
  'contextHash','policyHash','walkConfigurationHash','sourceBundleHash','sourceExperimentId','codeRevision']);
 if(b.schemaVersion!=='14B.adaptive-scientific-lineage.1'||typeof b.campaign!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(b.campaign)||/[\r\n]/.test(b.campaign)||
  !Number.isSafeInteger(b.campaignRevision)||b.campaignRevision<0||!Number.isSafeInteger(b.deadline)||b.deadline<1||
  [b.campaignConfigurationHash,b.campaignDigest,b.modelHash,b.contextHash,b.policyHash,b.walkConfigurationHash,b.sourceBundleHash].some(h=>!hash(h))||
  !adaptiveScientificPolicies.includes(b.policy)||typeof b.contextId!=='string'||!b.contextId||b.contextId.length>256||
  typeof b.codeRevision!=='string'||!/^[a-f0-9]{40}$/.test(b.codeRevision)||b.codeRevision.length!==40||!Array.isArray(b.dependencies)||b.dependencies.length!==4||
  b.sourceExperimentId!==adaptiveScientificSourceId(b.campaign,b.campaignConfigurationHash,b.policy,b.walkConfigurationHash)||contentHash(source)!==b.sourceBundleHash)throw Error('unbound adaptive lineage');
 b.dependencies.forEach((r,i)=>parseStageArtifactV2(r,b.campaign,b.campaignConfigurationHash,scientificStagesV2[i]));
 const parsed=parseScientificBundle(source,{taskClass:'execution',experimentId:b.sourceExperimentId,configurationHash:b.walkConfigurationHash},b.codeRevision),context=JSON.parse(parsed.contextBytes.toString());
 if(parsed.bundle.context.sha256!==b.contextHash||parsed.bundle.policy.sha256!==b.policyHash||context.context_id!==b.contextId||context.split!=='test')throw Error('adaptive source is not held-out lineage');
 return b;
}

/** Read-only bridge from four ACCEPTED scientific-v2 stages to the adaptive
 * source. Parent campaign hash and selected walk hash are deliberately separate.
 * It never reserves, funds, publishes, creates a session or acknowledges a task. */
/** One invocation may validate the same immutable bytes several times. Mutable
 * parent state and accepted references always go through the original ports. */
export function cacheAdaptiveUpstreamVersions(ports:ScientificInputPortsV2,signal:AbortSignal):ScientificInputPortsV2{
 const cache=new Map<string,Buffer>();
 let total=0;
 return {...ports,read:async(key,version)=>{
  signal.throwIfAborted();
  if(typeof version!=='string'||!version||version==='null'||version.length>1024||/[\x00-\x1f\x7f]/.test(version))
   throw Error('exact upstream object version required');
  const id=JSON.stringify([key,version]);
  let bytes=cache.get(id);
  if(!bytes){
   bytes=Buffer.from(await ports.read(key,version));
   signal.throwIfAborted();
   if(cache.size>=800||bytes.length>1048576||total+bytes.length>16000000)
    throw Error('adaptive invocation upstream cache bound exceeded');
   total+=bytes.length;
   cache.set(id,bytes);
  }
  return Buffer.from(bytes);
 }};
}

export async function inspectAdaptiveScientificSource(body:string,options:AdaptiveScientificSourceOptions,ports:ScientificInputPortsV2,
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 options=structuredClone(options);exact(options,['policy','codeRevision','settings']);
 if(!adaptiveScientificPolicies.includes(options.policy))throw Error('unapproved adaptive source policy');
 const work=parseScientificBoundWorkV2(body,'execution'),cache=new Map<string,Buffer>();let total=0;
 const read=async(key:string,version:string)=>{
  signal.throwIfAborted();const id=JSON.stringify([key,version]);let bytes=cache.get(id);
  if(!bytes){bytes=Buffer.from(await ports.read(key,version));signal.throwIfAborted();total+=bytes.length;
   if(bytes.length>1048576||total>16000000)throw Error('adaptive scientific source exceeds bounded profile');cache.set(id,bytes);}
  return Buffer.from(bytes);
 };
 const guarded={campaign:{inspect:async(id:string)=>{signal.throwIfAborted();return ports.campaign.inspect(id);}},
  completed:async(id:string,stage:any)=>{signal.throwIfAborted();return ports.completed(id,stage);},read};
 const proof=await inspectScientificInputsV2(body,'execution',guarded,clock);
 const file=async(stage:string,path:string)=>{const f=proof.manifests.find(m=>m.stage===stage)?.files.find(f=>f.path===path);if(!f)throw Error('required adaptive source file absent');return read(f.key,f.version_id);};
 const pilotFlags=proof.manifests.map(m=>m.files.some(f=>f.path==='pilot-stage-receipt.json'));
 if(pilotFlags.some(Boolean)&&!pilotFlags.every(Boolean))throw Error('mixed adaptive scientific source modes');
 const pilot=pilotFlags.every(Boolean),generation=JSON.parse((await file('generation','manifest.json')).toString()),
  selection=JSON.parse((await file('selection','manifest.json')).toString());
 let held:any,selected:any;
 if(pilot){
  const validations=[];
  for(const manifest of proof.manifests){
   const files=new Map<string,Uint8Array>();
   for(const f of manifest.files)files.set(f.path,await read(f.key,f.version_id));
   validations.push(validatePilotStageArtifacts(manifest,files));
  }
  if(new Set(validations.map(v=>v.profileHash)).size!==1)throw Error('mixed pilot profile receipts');
  exact(generation,['schema_version','experiment_id','configuration_hash','complete','expected_contexts','completed_contexts','candidate_rows','split_context_counts','family_candidate_counts','rejection_counts','entries','generator_version']);
  exact(selection,['schema_version','experiment_id','configuration_hash','complete','candidate_manifest_hash','model_manifest_hash','model_sha256','policies','entries','selector_version']);
  // Inner pilot configuration hashes identify the stage-local immutable
  // settings, not the parent campaign configuration. The accepted outer
  // StageArtifact already binds the parent campaign/configuration, while the
  // signed receipt output inventory binds these exact inner bytes.
  if(generation.schema_version!=='1.0.0'||generation.experiment_id!==work.experiment_id||!hash(generation.configuration_hash)||
   generation.complete!==true||generation.expected_contexts!==40||generation.completed_contexts!==40||generation.candidate_rows!==320||
   generation.generator_version!=='pilot-contexts.1'||!Array.isArray(generation.entries)||generation.entries.length!==40||
   selection.schema_version!=='1.0.0'||selection.experiment_id!==work.experiment_id||!hash(selection.configuration_hash)||
   selection.complete!==true||selection.selector_version!=='step09.1'||canonical(selection.policies)!==canonical([...adaptiveScientificPolicies])||
   !Array.isArray(selection.entries)||selection.entries.length!==8)throw Error('adaptive pilot manifest mismatch');
  for(let i=0;i<generation.entries.length;i++){
   const entry=generation.entries[i];exact(entry,['context_index','context_path','context_sha256','candidate_path','candidate_sha256','candidate_count']);
   const n=String(i).padStart(6,'0');
   if(entry.context_index!==i||entry.context_path!==`contexts/${n}.json`||entry.candidate_path!==`candidates/${n}.jsonl`||entry.candidate_count!==8||
    !hash(entry.context_sha256)||!hash(entry.candidate_sha256)||contentHash(await file('generation',entry.context_path))!==entry.context_sha256||
    contentHash(await file('generation',entry.candidate_path))!==entry.candidate_sha256)throw Error('adaptive pilot generation binding mismatch');
  }
  let previous=-1;
  for(const entry of selection.entries){
   exact(entry,['context_id','context_index','selections','trace_path','trace_sha256']);
   if(!Number.isSafeInteger(entry.context_index)||entry.context_index<=previous||entry.context_index<0||entry.context_index>=40||
    typeof entry.context_id!=='string'||!entry.context_id)throw Error('adaptive pilot selection order mismatch');
   previous=entry.context_index;const n=String(entry.context_index).padStart(6,'0'),source=generation.entries[entry.context_index],
    contextBytes=await file('generation',source.context_path),contextDoc=JSON.parse(contextBytes.toString()),trace=await file('selection',entry.trace_path);
   if(entry.trace_path!==`context-${n}/decision-trace.json`||contentHash(trace)!==entry.trace_sha256||contextDoc.context_id!==entry.context_id||contextDoc.split!=='test'||
    contentHash(contextBytes)!==source.context_sha256)throw Error('adaptive pilot TEST context mismatch');
   exact(entry.selections,[...adaptiveScientificPolicies]);
   for(const policyName of adaptiveScientificPolicies){
    const choice=entry.selections[policyName];exact(choice,['candidate_id','configuration_hash','path','sha256']);
    const path=`context-${n}/selected-configurations/${policyName}.json`,bytes=await file('selection',path),doc=JSON.parse(bytes.toString());
    if(choice.path!==path||contentHash(bytes)!==choice.sha256||!hash(choice.configuration_hash)||doc.configuration_hash!==choice.configuration_hash||
     doc.candidate?.candidate_id!==choice.candidate_id||doc.candidate?.configuration_hash!==doc.configuration_hash)
     throw Error('adaptive pilot selected policy mismatch');
   }
  }
  held=generation.entries[selection.entries[0].context_index];selected=selection.entries[0].selections[options.policy];
 }else{
  held=JSON.parse((await file('selection','v2-held-out.json')).toString());
  if(generation.complete!==true||generation.experiment_id!==work.experiment_id||!Array.isArray(generation.entries)||generation.entries.length!==10||
   !Number.isSafeInteger(held.context_index)||held.context_index<0||held.context_index>=10||canonical(generation.entries[held.context_index])!==canonical(held))throw Error('adaptive held-out descriptor mismatch');
  selected=selection.entries?.[0]?.selections?.[options.policy];
 }
 const context=await file('generation',held.context_path),contextDoc=JSON.parse(context.toString());
 if(contentHash(context)!==held.context_sha256||contextDoc.split!=='test')throw Error('adaptive execution requires accepted TEST context');
 const selectedPath=`context-${String(held.context_index).padStart(6,'0')}/selected-configurations/${options.policy}.json`,policy=await file('selection',selectedPath),policyDoc=JSON.parse(policy.toString());
 const modelHash=contentHash(await file('training','accepted-model.onnx'));
 if(selection.complete!==true||selection.experiment_id!==work.experiment_id||selection.entries?.length!==(pilot?8:1)||selection.entries[0].context_id!==contextDoc.context_id||
  selection.model_sha256!==modelHash||selection.model_manifest_hash!==contentHash(await file('training','manifest.json'))||
  selection.candidate_manifest_hash!==contentHash(await file('generation','manifest.json'))||selected?.path!==selectedPath||selected.sha256!==contentHash(policy)||
  selected.configuration_hash!==policyDoc.configuration_hash||selected.candidate_id!==policyDoc.candidate?.candidate_id||
  policyDoc.candidate?.configuration_hash!==policyDoc.configuration_hash)throw Error('adaptive selection/model provenance mismatch');
 const encode=(bytes:Buffer)=>({base64:bytes.toString('base64'),sha256:contentHash(bytes)});
 const sourceExperimentId=adaptiveScientificSourceId(work.experiment_id,work.configuration_hash,options.policy,policyDoc.configuration_hash);
 const source=Buffer.from(JSON.stringify({schema_version:'14A.1',experiment_id:sourceExperimentId,configuration_hash:policyDoc.configuration_hash,
  code_revision:options.codeRevision,context:encode(context),policy:encode(policy),settings:options.settings}));
 const after=await ports.campaign.inspect(work.experiment_id);signal.throwIfAborted();
 if(after.revision!==proof.campaignRevision||after.digest!==proof.campaignDigest||after.state.cancelled||clock()>=after.state.deadline)throw Error('adaptive parent changed during source verification');
 const lineage:AdaptiveScientificLineage={schemaVersion:'14B.adaptive-scientific-lineage.1',campaign:work.experiment_id,campaignConfigurationHash:work.configuration_hash,
  campaignRevision:proof.campaignRevision,campaignDigest:proof.campaignDigest,deadline:after.state.deadline,dependencies:structuredClone([...work.dependencies]),
  policy:options.policy,modelHash,contextId:contextDoc.context_id,contextHash:contentHash(context),policyHash:contentHash(policy),
  walkConfigurationHash:policyDoc.configuration_hash,sourceBundleHash:contentHash(source),sourceExperimentId,codeRevision:options.codeRevision};
 const bytes=Buffer.from(JSON.stringify(lineage)),lineageHash=contentHash(bytes);parseAdaptiveScientificLineage(bytes,lineageHash,source);
 return {lineage,lineageHash,source,sourceHash:lineage.sourceBundleHash};
}
