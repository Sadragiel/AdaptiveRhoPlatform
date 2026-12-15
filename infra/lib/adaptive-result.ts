import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import {parseScientificBundle} from './scientific-worker.js';
import {validateAdaptiveProgress} from './adaptive-scientific-worker.js';

export interface AdaptiveResultExpectation {
  dispatch:string;taskId:string;assignmentHash:string;runtimeInventoryHash:string;
  finalObservationHash:string;resultHash:string;
}
const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('unexpected adaptive result fields');};
function file(value:any,maximum=1048576){
  exact(value,['base64','sha256']);
  if(typeof value.base64!=='string'||value.base64.length>Math.ceil(maximum/3)*4)throw Error('adaptive result file too large');
  const bytes=Buffer.from(value.base64,'base64');
  if(!bytes.length||bytes.length>maximum||bytes.toString('base64')!==value.base64||contentHash(bytes)!==value.sha256)
    throw Error('adaptive result file integrity mismatch');
  return bytes;
}

/** Integrity/provenance/counter validation only. NOT mathematical acceptance or
 * STOPPED proof. All expectations come from the trusted host and durable sink. */
export function verifyAdaptiveResult(input:Uint8Array,output:Uint8Array,e:AdaptiveResultExpectation){
  const d=parseAdaptiveDispatch(e.dispatch);
  if([e.assignmentHash,e.runtimeInventoryHash,e.finalObservationHash,e.resultHash].some(h=>typeof h!=='string'||h.length!==71||!/^sha256:[a-f0-9]{64}$/.test(h))||
    output.byteLength>5*1048576||contentHash(output)!==e.resultHash||input.byteLength!==d.input.bytes||contentHash(input)!==d.input.sha256)
    throw Error('adaptive result expected integrity mismatch');
  const r=JSON.parse(Buffer.from(output).toString('utf8'));
  exact(r,['schemaVersion','dispatchHash','taskId','assignmentHash','runtimeInventoryHash','finalObservation','files']);
  if(r.schemaVersion!=='14B.adaptive-result.1'||r.dispatchHash!==contentHash(Buffer.from(e.dispatch))||r.taskId!==e.taskId||
    r.assignmentHash!==e.assignmentHash||r.runtimeInventoryHash!==e.runtimeInventoryHash||r.finalObservation?.sha256!==e.finalObservationHash)
    throw Error('adaptive result provenance mismatch');
  const final=validateAdaptiveProgress(file(r.finalObservation,8192).toString('utf8'),e.dispatch,e.taskId),t=final.Progress.Telemetry;
  if(!t.Final||t.QueueDepth!==0||final.GeneratedAtUnixMilliseconds>=d.deadline*1000)throw Error('incomplete adaptive final observation');
  exact(r.files,['result.json','manifest.json','runtime.json']);
  const result=JSON.parse(file(r.files['result.json']).toString('utf8')),manifest=JSON.parse(file(r.files['manifest.json']).toString('utf8')),
    runtime=JSON.parse(file(r.files['runtime.json']).toString('utf8'));
  const parsed=parseScientificBundle(input,{taskClass:'execution',experimentId:d.experimentId,configurationHash:d.configurationHash},d.runtime.codeRevision);
  const context=JSON.parse(parsed.contextBytes.toString('utf8'));
  for(const doc of [result,manifest])if(doc.schema_version!=='1.0.0'||doc.runner_version!=='step14a.1'||
    doc.experiment_id!==d.experimentId||doc.configuration_hash!==d.configurationHash||doc.selected_policy_sha256!==parsed.bundle.policy.sha256)
    throw Error('adaptive scientific provenance mismatch');
  if(manifest.complete!==true||manifest.result_sha256!==r.files['result.json'].sha256||manifest.logical_signature!==result.logical_signature||
    typeof result.logical_signature!=='string'||result.logical_signature.length!==71||!/^sha256:[a-f0-9]{64}$/.test(result.logical_signature)||
    result.worker_count!==1||typeof result.verified!=='boolean'||['context_id','curve_id','subgroup_id'].some(k=>result[k]!==context[k]))
    throw Error('adaptive scientific linkage mismatch');
  for(const [key,name]of Object.entries({steps:'Steps',submitted_points:'SubmittedPoints',lease_retries:'LeaseRetries',
    injected_failures:'Failures',informative_collisions:'InformativeCollisions',uninformative_collisions:'UninformativeCollisions'}))
    if(result.logical_metrics?.[key]!==t[name])throw Error('adaptive final counters disagree with scientific result');
  if(runtime.schema_version!=='1.0.0'||runtime.elapsed_seconds!==t.ElapsedSeconds||runtime.queue_capacity!==t.QueueCapacity||
    runtime.mean_store_latency_milliseconds!==(t.StoreSubmissions?t.StoreLatencyMilliseconds/t.StoreSubmissions:0))
    throw Error('adaptive final runtime counters mismatch');
  if(result.verified){
    if(typeof result.discrete_log!=='string'||result.discrete_log.length>4096||!/^(0|[1-9][0-9]*)$/.test(result.discrete_log)||/[\r\n]/.test(result.discrete_log)||
      BigInt(result.discrete_log)>=BigInt(context.subgroup_order)||
      (context.validation_scalar!==undefined&&result.discrete_log!==context.validation_scalar))throw Error('adaptive scalar bound/known answer mismatch');
  }else if(result.discrete_log!==null)throw Error('adaptive unverified scalar');
  return {resultHash:e.resultHash,token:d.token,fence:d.fence,planHash:d.planHash,partition:d.partition,
    reportedVerified:result.verified as boolean,discreteLog:result.discrete_log as string|null,
    equationVerified:false as const};
}
