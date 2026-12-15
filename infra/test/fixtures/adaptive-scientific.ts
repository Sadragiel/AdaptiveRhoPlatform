/** Small SYNTHETIC accepted-store/semantic ports for adversarial unit tests.
 * Not a scientific dataset or AWS acceptance proof. Real replay has a separate QA script. */
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {scientificStagesV2,scientificWorkKeyV2,type StageArtifactV2} from '../../lib/scientific-work-contract-v2.js';
import {inspectAdaptiveScientificSource,type AdaptiveScientificSourceOptions} from '../../lib/adaptive-scientific-lineage.js';
import {collectAdaptiveResult} from '../../lib/adaptive-result-collector.js';
import type {AdaptiveScientificFinalizationPorts} from '../../lib/adaptive-scientific-finalization.js';
import {fixture as resultFixture,hash,h} from './adaptive-result.js';
export const signal=new AbortController().signal,clock=()=>1001;
export const encode=(value:any)=>{const bytes=Buffer.from(JSON.stringify(value));return {base64:bytes.toString('base64'),sha256:contentHash(bytes)};};
export async function lineageFixture(mutate?:(data:any)=>void){
 const f=await resultFixture(),bundle=JSON.parse(f.input.toString()),context=JSON.parse(Buffer.from(bundle.context.base64,'base64').toString()),
  policy=JSON.parse(Buffer.from(bundle.policy.base64,'base64').toString());context.split='test';
 const data={context,policy,model:Buffer.from('SYNTHETIC_ONNX'),selectionOverrides:{} as any,heldOverrides:{} as any};mutate?.(data);
 const id='v2-lineage-unit',campaignHash=h('0'),image=h('1'),objects=new Map<string,Buffer>(),refs:StageArtifactV2[]=[];
 const put=(stage:any,files:Record<string,Buffer>)=>{
  const prefix=scientificWorkKeyV2(id,campaignHash,stage),rows=Object.entries(files).map(([path,bytes])=>{
   const sha256=contentHash(bytes),key=`${prefix}/objects/${sha256.slice(7)}`,version_id='file-v1';objects.set(JSON.stringify([key,version_id]),bytes);
   return {path,key,version_id,sha256,bytes:bytes.length};});
  const bytes=Buffer.from(JSON.stringify({schema_version:'2.0.0',stage,experiment_id:id,configuration_hash:campaignHash,image_digest:image,dependencies:[...refs],files:rows}));
  const ref={stage,experiment_id:id,configuration_hash:campaignHash,key:`${prefix}/manifest.json`,version_id:'manifest-v1',sha256:contentHash(bytes)};
  refs.push(ref);objects.set(JSON.stringify([ref.key,ref.version_id]),bytes);
 };
 const raw=(x:any)=>Buffer.from(JSON.stringify(x)),held={context_index:9,context_path:'contexts/000009.json',context_sha256:hash(context)},
  generation=raw({complete:true,experiment_id:id,entries:Array.from({length:10},(_,i)=>i===9?held:{context_index:i})}),
  training=raw({schema_version:'unit-test-only'}),path='context-000009/selected-configurations/multi_criteria.json',
  selection=raw({complete:true,experiment_id:id,model_sha256:contentHash(data.model),model_manifest_hash:contentHash(training),candidate_manifest_hash:contentHash(generation),
   entries:[{context_id:context.context_id,selections:{multi_criteria:{path,sha256:hash(policy),configuration_hash:policy.configuration_hash,candidate_id:policy.candidate.candidate_id}}}],...data.selectionOverrides});
 put('generation',{'manifest.json':generation,[held.context_path]:raw(context)});
 put('evaluation',{'manifest.json':raw({synthetic:true})});
 put('training',{'manifest.json':training,'accepted-model.onnx':data.model,'dataset-metadata.json':raw({synthetic:true}),'v2-training-lineage.json':raw({synthetic:true})});
 put('selection',{'manifest.json':selection,'v2-held-out.json':raw({...held,...data.heldOverrides}),[path]:raw(policy)});
 const snapshot:any={registration:{campaignId:id,configurationHash:campaignHash,envelope:{stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:image}]))}},
  state:{cancelled:false,deadline:3000},revision:4,digest:h('2'),canonical:'SYNTHETIC_PARENT'};
 const ports={campaign:{inspect:async()=>structuredClone(snapshot)},completed:async(_id:string,stage:any)=>structuredClone(refs.find(r=>r.stage===stage)!),
  read:async(key:string,version:string)=>{const b=objects.get(JSON.stringify([key,version]));if(!b)throw Error('no exact fixture version');return Buffer.from(b);}};
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:id,configuration_hash:campaignHash,dependencies:refs,callback_token_hash:h('3')}),
  options:AdaptiveScientificSourceOptions={policy:'multi_criteria',codeRevision:f.d.runtime.codeRevision,settings:bundle.settings};
 return {f,body,options,ports,snapshot,objects,refs,data};
}

export async function finalizationFixture(){
 const up=await lineageFixture(),source=await inspectAdaptiveScientificSource(up.body,up.options,up.ports,signal,clock),f=up.f,d=f.d;
 d.experimentId=source.lineage.sourceExperimentId;d.input={...d.input,sha256:source.sourceHash,bytes:source.source.length,
  key:`adaptive/${d.campaign}/${d.epochId}/inputs/${source.sourceHash.slice(7)}.json`};
 const plan={CampaignId:d.campaign,Parameters:{EpochId:d.epochId},LogicalPartitions:1};d.logicalPartitions=1;d.planHash=hash(plan);
 f.report.Progress.LogicalPartitions=1;f.report.Progress.PlanHash=d.planHash;f.report.Progress.Telemetry.ExperimentId=d.experimentId;
 f.science.experiment_id=d.experimentId;f.science.selected_policy_sha256=source.lineage.policyHash;f.r.files['result.json']=encode(f.science);
 const manifest=JSON.parse(Buffer.from(f.r.files['manifest.json'].base64,'base64').toString());manifest.experiment_id=d.experimentId;manifest.result_sha256=f.r.files['result.json'].sha256;
 manifest.selected_policy_sha256=source.lineage.policyHash;f.r.files['manifest.json']=encode(manifest);f.r.finalObservation=encode(f.report);f.r.dispatchHash=hash(d);
 const output=Buffer.from(JSON.stringify(f.r)),expectation={...f.expectation,dispatch:JSON.stringify(d),resultHash:contentHash(output),finalObservationHash:f.r.finalObservation.sha256},
  locator={key:`adaptive/${d.campaign}/${d.epochId}/results/${d.token}/${expectation.resultHash.slice(7)}.json`,version:'result-v1',sha256:expectation.resultHash,bytes:output.length};
 const state:any={SchemaVersion:'14B.adaptive-session.2',Revision:4,LastObservedUnixSeconds:1000,Cancelled:false,
  Campaign:{Boundary:{Plan:plan,Pending:null,Stopped:false},Starts:[{Token:d.token,Fence:1,PlanHash:d.planHash,EpochId:d.epochId,Partition:0,TaskStopped:true,Outcome:0,ReservedMicroUsd:100}],Closures:[]},
  Tasks:[{Token:d.token,Fence:1,TaskId:expectation.taskId}],Results:[]};
 const initialHash=h('4'),rows=new Map<string,string>(),effects=new Map<string,string>([[d.token,JSON.stringify(d)]]),
  objects=new Map<string,Buffer>([[JSON.stringify([d.input.key,d.input.version]),source.source],[JSON.stringify([locator.key,locator.version]),output]]);
 const sessions={inspect:async()=>({canonical:JSON.stringify(state),digest:hash(state),initialDigest:initialHash,summary:{} as any}),
  inspectEffect:async(_id:string,_kind:any,t:string)=>{const canonical=effects.get(t);return canonical?{canonical,digest:contentHash(Buffer.from(canonical)),createdAt:1000}:null;},
  apply:async(_id:string,cmd:any)=>{state.Revision++;state.Campaign.Starts[0].Outcome=1;state.Results.push({Token:cmd.Token,Fence:cmd.Fence,PlanHash:cmd.ExpectedPlanHash,Outcome:1,ArtifactHash:cmd.ArtifactHash});return {} as any;}};
 const equation={sourceHash:h('f'),verify:async(input:Uint8Array,result:Uint8Array)=>({schemaVersion:'14B.adaptive-equation.1' as const,inputHash:contentHash(input),resultHash:contentHash(result),
  contextId:source.lineage.contextId,datasetSplit:'test' as const,regime:'bounded-weierstrass-pq4096' as const,equationVerified:true,discreteLog:'203'})},
  receipts={read:async(_id:string,t:string)=>rows.get(t)??null,putOnce:async(_id:string,t:string,raw:string)=>{rows.set(t,raw);}};
 await collectAdaptiveResult(sessions,receipts,equation,source.source,output,expectation,locator,signal,clock);
 state.Campaign.Closures.push({EpochId:d.epochId,Completed:true,Reason:'completed'});
 const scope={campaign:d.campaign,initialSessionHash:initialHash,lineageHash:source.lineageHash,runtimeInventoryHash:f.r.runtimeInventoryHash,
  validatorSourceHash:equation.sourceHash,runtime:d.runtime,executionEnvironment:'local-simulation' as const};
 const ports:AdaptiveScientificFinalizationPorts={parent:up.ports,sessions,receipts:{...receipts,putOnce:async()=>{throw Error('read-only finalizer');}},equation,
  read:async(r)=>{const bytes=objects.get(JSON.stringify([r.key,r.version]));if(!bytes)throw Error('no exact result version');return Buffer.from(bytes);},
  observe:async(raw,taskId)=>{const d=JSON.parse(raw);return {taskArn:taskId,clusterArn:d.runtime.cluster,taskDefinitionArn:d.runtime.taskDefinition,startedBy:d.token,
   createdAt:new Date(1000000),lastStatus:'STOPPED',cpu:'1024',memory:'2048',launchType:'FARGATE',containers:[{name:'worker',imageDigest:d.runtime.imageDigest,lastStatus:'STOPPED',exitCode:0}],
   tags:Object.entries({AdaptiveCampaignId:d.campaign,AdaptiveAttemptId:d.token,AdaptivePlanHash:d.planHash,AdaptiveDispatchHash:contentHash(Buffer.from(raw)),AdaptiveEpochId:d.epochId,
    AdaptiveConfigurationHash:d.configurationHash}).map(([key,value])=>({key,value}))};}};
 return {...up,source,scope,ports,state,rows,effects,objects,expectation};
}
