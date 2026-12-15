import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import type {AdaptiveTaskDispatch} from '../../lib/adaptive-task-lifecycle.js';

export const hash=(x:any)=>contentHash(Buffer.from(JSON.stringify(x))),h=(c:string)=>'sha256:'+c.repeat(64);
const file=(x:any)=>{const b=Buffer.from(JSON.stringify(x));return {base64:b.toString('base64'),sha256:contentHash(b)};};
export async function fixture(){
 const context=await readFile(resolve('../artifacts/generated/step06-smoke/contexts/000000.json')),
  policy=await readFile(resolve('../artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
 const b={schema_version:'14A.1',experiment_id:'contract-test',configuration_hash:JSON.parse(policy.toString()).configuration_hash,
  code_revision:'a'.repeat(40),context:{base64:context.toString('base64'),sha256:contentHash(context)},policy:{base64:policy.toString('base64'),sha256:contentHash(policy)},
  settings:{walk_count:128,distinguished_bits:3,max_segment_steps:256}};
 const input=Buffer.from(JSON.stringify(b)),account='0'.repeat(12);
 const d:AdaptiveTaskDispatch={schemaVersion:'14B.adaptive-dispatch.1',campaign:'contract-test',token:'00000000-0000-0000-0000-000000000001',fence:1,planHash:h('a'),
  epochId:'initial',experimentId:b.experiment_id,configurationHash:b.configuration_hash,executionProfileHash:h('b'),partition:0,logicalPartitions:2,deadline:2000,
  runtime:{cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,
   imageDigest:h('c'),codeRevision:b.code_revision,workerDllSha256:h('d'),taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
   executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
   bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30},
  input:{key:`adaptive/contract-test/initial/inputs/${contentHash(input).slice(7)}.json`,version:'v1',sha256:contentHash(input),bytes:input.length}};
 const taskId=d.runtime.cluster.replace(':cluster/',':task/')+'/'+ '1'.repeat(32);
 const report={TaskId:taskId,GeneratedAtUnixMilliseconds:1000000,Progress:{PlanHash:d.planHash,Token:d.token,Fence:1,Partition:0,LogicalPartitions:2,
  Telemetry:{Sequence:0,ExperimentId:d.experimentId,ConfigurationHash:d.configurationHash,ElapsedSeconds:1,Steps:100,SubmittedPoints:10,QueueDepth:0,QueueCapacity:8,
   LeaseRetries:0,Failures:0,InformativeCollisions:1,UninformativeCollisions:0,MemoryBytes:1000,StoreSubmissions:2,StoreLatencyMilliseconds:20,Final:true}}};
 const c=JSON.parse(context.toString()),identity={schema_version:'1.0.0',runner_version:'step14a.1',experiment_id:d.experimentId,configuration_hash:d.configurationHash,
  selected_policy_sha256:b.policy.sha256,logical_signature:h('e')};
 const science={...identity,context_id:c.context_id,curve_id:c.curve_id,subgroup_id:c.subgroup_id,worker_count:1,verified:true,discrete_log:'203',
  logical_metrics:{steps:100,submitted_points:10,lease_retries:0,injected_failures:0,informative_collisions:1,uninformative_collisions:0}};
 const resultFile=file(science);
 const r={schemaVersion:'14B.adaptive-result.1',dispatchHash:hash(d),taskId,assignmentHash:h('f'),runtimeInventoryHash:h('d'),finalObservation:file(report),
  files:{'result.json':resultFile,'manifest.json':file({...identity,complete:true,result_sha256:resultFile.sha256}),
   'runtime.json':file({schema_version:'1.0.0',elapsed_seconds:1,queue_capacity:8,mean_store_latency_milliseconds:10})}};
 const expectation={dispatch:JSON.stringify(d),taskId,assignmentHash:r.assignmentHash,runtimeInventoryHash:r.runtimeInventoryHash,finalObservationHash:r.finalObservation.sha256,resultHash:hash(r)};
 return {d,report,r,expectation,input,science};
}
