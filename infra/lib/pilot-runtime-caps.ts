/** Static admission proof for the bounded pilot topology. This proves that the
 * reviewed graph and launch plan fit the configured service-volume envelope;
 * it is not an AWS price quote or an invoice guarantee. */
import assert from 'node:assert/strict';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';

const minimumQuantities=Object.freeze({lambdaInvocations:700,lambdaBillableSeconds:30,lambdaMemoryMiB:256,
 stateTransitions:4000,dynamoReadUnits:30000,dynamoWriteUnits:10000,s3Gets:10000,s3Puts:2500,kmsRequests:2500,
 logIngestBytes:20000000,networkBytes:100000000,s3StorageBytesMonth:100000000,dynamoStorageBytesMonth:20000000,
 pitrBytesMonth:20000000,logsStorageBytesMonth:20000000});

export function admitPilotRuntimeCapsV1(input:{profile:any;graph:any;manifest:any;plan:LaunchPlanV2;costEnvelope:any}){
 const {profile:p,graph:g,manifest:m,costEnvelope:c}=structuredClone(input),plan=parseLaunchPlanV2(Buffer.from(JSON.stringify(input.plan)));
 assert.equal(p.schema_version,'pilot-profile.1');assert.equal(p.maximum_task_starts,8);assert.equal(p.maximum_concurrent_workers,2);
 assert.equal(p.unit_deadline_seconds,120);assert.equal(p.maximum_artifact_bytes,128*1024*1024);assert.equal(p.arithmetic_max_bits,255);
 assert.equal(g.schema_version,'pilot-campaign-graph.1');assert.equal(g.profile_hash,m.profile_hash);assert.equal(g.planned_task_starts,7);
 assert.equal(g.maximum_task_starts,8);assert.equal(g.maximum_concurrent_tasks,2);assert.equal(g.retry_slots,1);assert.equal(g.starts.length,7);
 assert.deepEqual(g.starts.map((x:any)=>x.stage),['generation','evaluation','training','selection','execution','execution','reduction']);
 assert.equal(m.schema_version,'pilot-release-bundle.1');assert.equal(m.campaign,plan.campaignId);assert.equal(m.configuration_hash,plan.configurationHash);
 assert.deepEqual(m.task_starts,{normal:7,maximum_including_reconciliation:8,concurrency:2});assert.equal(m.settings.length,7);
 assert.equal(new Set(m.settings.map((x:any)=>x.key)).size,7);assert(m.settings.every((x:any)=>Number.isSafeInteger(x.bytes)&&x.bytes<=262144));
 assert(Object.values(plan.stages).every(s=>s.workerSeconds<=120));assert.equal(Object.values(plan.stages).reduce((n,s)=>n+s.settings.length,0),7);
 assert.equal(c.schemaVersion,'pilot-cost-envelope.1');assert.equal(c.compute.maximumTaskStarts,8);assert.equal(c.compute.taskDeadlineSeconds,120);
 assert.equal(c.compute.vcpu,1);assert.equal(c.compute.memoryGiB,2);assert.equal(c.compute.watchdogLagSeconds,60);assert.equal(c.compute.stopGraceSeconds,30);
 for(const [key,value] of Object.entries(minimumQuantities))assert(c.quantities[key]>=value,`cost quantity below reviewed cap: ${key}`);
 return Object.freeze({schemaVersion:'pilot-runtime-caps-proof.1',plannedTaskStarts:7,maximumTaskStarts:8,
  maximumConcurrentWorkers:2,maximumTaskSeconds:120,maximumArtifactBytes:128*1024*1024,
  settingsObjects:7,serviceQuantityEnvelope:Object.freeze({...minimumQuantities}),runtimeQuantityCapsEnforced:true,
  invoiceCeilingGuaranteed:false,financialPass:false,launchAuthorized:false});
}
