/** Synthetic 40/8 pilot upstream accepted-store fixture. It mirrors the
 * deployed pilot artifact shape without containing research measurements. */
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveScientificPolicies,type AdaptiveScientificSourceOptions} from '../../lib/adaptive-scientific-lineage.js';
import {scientificStagesV2,scientificWorkKeyV2,type StageArtifactV2} from '../../lib/scientific-work-contract-v2.js';
import {fixture as resultFixture,h} from './adaptive-result.js';

const raw=(value:any)=>Buffer.from(JSON.stringify(value));
export interface PilotFixtureMutation {
 indices:number[];omitReceiptStage?:string;nonTestIndex?:number;profileMismatchStage?:string;
 policyConfigurationMismatch?:boolean;selectionContextMismatch?:boolean;
}
export async function pilotLineageFixture(mutate?:(data:PilotFixtureMutation)=>void){
 const f=await resultFixture(),bundle=JSON.parse(f.input.toString()),baseContext=JSON.parse(Buffer.from(bundle.context.base64,'base64').toString()),
  basePolicy=JSON.parse(Buffer.from(bundle.policy.base64,'base64').toString()),pilot:PilotFixtureMutation={indices:[16,17,18,19,36,37,38,39]};
 mutate?.(pilot);
 const id='v2-pilot-lineage-unit',configurationHash=h('0'),image=h('1'),profileHash=h('2'),objects=new Map<string,Buffer>(),refs:StageArtifactV2[]=[];
 const put=(stage:any,files:Record<string,Buffer>)=>{
  const prefix=scientificWorkKeyV2(id,configurationHash,stage),rows=Object.entries(files).map(([path,bytes])=>{
   const sha256=contentHash(bytes),key=`${prefix}/objects/${sha256.slice(7)}`,version_id='file-v1';objects.set(JSON.stringify([key,version_id]),bytes);
   return {path,key,version_id,sha256,bytes:bytes.length};});
  const bytes=raw({schema_version:'2.0.0',stage,experiment_id:id,configuration_hash:configurationHash,image_digest:image,dependencies:[...refs],files:rows});
  const ref={stage,experiment_id:id,configuration_hash:configurationHash,key:`${prefix}/manifest.json`,version_id:'manifest-v1',sha256:contentHash(bytes)};
  refs.push(ref);objects.set(JSON.stringify([ref.key,ref.version_id]),bytes);
 };
 const receipt=(stage:string,files:Record<string,Buffer>,result:Record<string,unknown>)=>{
  if(pilot.omitReceiptStage===stage||pilot.omitReceiptStage==='all')return files;
  const outputs=Object.fromEntries(Object.entries(files).map(([path,bytes])=>[path,contentHash(bytes)]));
  return {...files,'pilot-stage-receipt.json':raw({schema_version:'pilot-stage-receipt.1',stage:stage==='selection'?'selection-r8':stage,
   profile_hash:pilot.profileMismatchStage===stage?h('3'):profileHash,settings_sha256:h('4'),host_acceptance_required:true,inputs:{},outputs,result})};
 };
 const contexts:Buffer[]=[],generationFiles:Record<string,Buffer>={},generationEntries=[];
 for(let index=0;index<40;index++){
  const n=String(index).padStart(6,'0'),context=structuredClone(baseContext),candidate=Buffer.from(JSON.stringify({context_index:index})+'\n');
  context.context_id=index===16?baseContext.context_id:`${baseContext.context_id}-${n}`;
  context.split=pilot.indices.includes(index)&&pilot.nonTestIndex!==index?'test':'train';
  const contextBytes=raw(context);contexts[index]=contextBytes;generationFiles[`contexts/${n}.json`]=contextBytes;generationFiles[`candidates/${n}.jsonl`]=candidate;
  generationEntries.push({context_index:index,context_path:`contexts/${n}.json`,context_sha256:contentHash(contextBytes),
   candidate_path:`candidates/${n}.jsonl`,candidate_sha256:contentHash(candidate),candidate_count:8});
 }
 const generation=raw({schema_version:'1.0.0',experiment_id:id,configuration_hash:h('8'),complete:true,expected_contexts:40,
  completed_contexts:40,candidate_rows:320,split_context_counts:{train:32,test:8},family_candidate_counts:{},rejection_counts:{},entries:generationEntries,generator_version:'pilot-contexts.1'});
 generationFiles['manifest.json']=generation;
 put('generation',receipt('generation',generationFiles,{candidate_rows:320}));
 const evaluation=raw({schema_version:'1.0.0',experiment_id:id,complete:true,evaluator_version:'step07.1',input_manifest_hash:contentHash(generation)});
 put('evaluation',receipt('evaluation',{'manifest.json':evaluation},{label_rows:320}));
 const model=Buffer.from('SYNTHETIC_PILOT_ONNX'),metadata=raw({candidate_manifest_hash:contentHash(generation),label_manifest_hash:contentHash(evaluation)}),
  training=raw({schema_version:'1.0.0',experiment_id:id,complete:true,trainer_version:'step08.1',artifacts:{
   'accepted-model.onnx':{sha256:contentHash(model)},'dataset-metadata.json':{sha256:contentHash(metadata)}}});
 put('training',receipt('training',{'manifest.json':training,'accepted-model.onnx':model,'dataset-metadata.json':metadata},{}));
 const selectionFiles:Record<string,Buffer>={},selectionEntries=pilot.indices.map((index,position)=>{
  const n=String(index).padStart(6,'0'),context=JSON.parse(contexts[index].toString()),selections:Record<string,unknown>={},trace=raw({context_index:index});
  for(const policyName of adaptiveScientificPolicies){
   const path=`context-${n}/selected-configurations/${policyName}.json`,doc=structuredClone(basePolicy),bytes=raw(doc);selectionFiles[path]=bytes;
   selections[policyName]={candidate_id:doc.candidate.candidate_id,configuration_hash:pilot.policyConfigurationMismatch&&position===0?h('5'):doc.configuration_hash,
    path,sha256:contentHash(bytes)};
  }
  const tracePath=`context-${n}/decision-trace.json`;selectionFiles[tracePath]=trace;
  return {context_id:pilot.selectionContextMismatch&&position===0?'foreign-context':context.context_id,context_index:index,selections,
   trace_path:tracePath,trace_sha256:contentHash(trace)};
 });
 const selection=raw({schema_version:'1.0.0',experiment_id:id,configuration_hash:h('9'),complete:true,
  candidate_manifest_hash:contentHash(generation),model_manifest_hash:contentHash(training),model_sha256:contentHash(model),
  policies:[...adaptiveScientificPolicies],entries:selectionEntries,selector_version:'step09.1'});
 selectionFiles['manifest.json']=selection;put('selection',receipt('selection',selectionFiles,{contexts:8}));
 const snapshot:any={registration:{campaignId:id,configurationHash,envelope:{stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:image}]))}},
  state:{cancelled:false,deadline:3000},revision:4,digest:h('6'),canonical:'SYNTHETIC_PILOT_PARENT'};
 const ports={campaign:{inspect:async()=>structuredClone(snapshot)},completed:async(_id:string,stage:any)=>structuredClone(refs.find(r=>r.stage===stage)!),
  read:async(key:string,version:string)=>{const bytes=objects.get(JSON.stringify([key,version]));if(!bytes)throw Error('no exact pilot fixture version');return Buffer.from(bytes);}};
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:id,configuration_hash:configurationHash,dependencies:refs,callback_token_hash:h('7')}),
  options:AdaptiveScientificSourceOptions={policy:'multi_criteria',codeRevision:f.d.runtime.codeRevision,settings:bundle.settings};
 return {f,body,options,ports,snapshot,objects,refs,pilot,contexts};
}
