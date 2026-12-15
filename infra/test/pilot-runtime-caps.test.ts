import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {admitPilotRuntimeCapsV1} from '../lib/pilot-runtime-caps.js';import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
const root=resolve(__dirname,'../..'),read=(p:string)=>JSON.parse(readFileSync(resolve(root,p),'utf8'));
const profile=read('configs/pilot/protocol-draft-v1.json'),manifest=read('artifacts/pre-pilot/20260918-pilot-release-bundle-v1/manifest.json'),costEnvelope=read('configs/pilot/cost-envelope-draft-v1.json');
const plan:any=structuredClone(launchFixtureV2().plan);for(const s of Object.values(plan.stages) as any[])s.workerSeconds=120;
manifest.campaign=plan.campaignId;manifest.configuration_hash=plan.configurationHash;
const graph={schema_version:'pilot-campaign-graph.1',profile_hash:manifest.profile_hash,planned_task_starts:7,maximum_task_starts:8,maximum_concurrent_tasks:2,retry_slots:1,
 starts:['generation','evaluation','training','selection','execution','execution','reduction'].map((stage,start_index)=>({stage,start_index}))};
test('bounded pilot graph fits the reviewed service-volume envelope',()=>{const p=admitPilotRuntimeCapsV1({profile,graph,manifest,plan,costEnvelope});assert.equal(p.runtimeQuantityCapsEnforced,true);assert.equal(p.invoiceCeilingGuaranteed,false);});
test('runtime caps reject an eighth normal start, longer task or smaller quantity envelope',()=>{
 const a=structuredClone(graph);a.starts.push({stage:'reduction',start_index:7});a.planned_task_starts=8;assert.throws(()=>admitPilotRuntimeCapsV1({profile,graph:a,manifest,plan,costEnvelope}));
 const b=structuredClone(plan);b.stages.training.workerSeconds=121;assert.throws(()=>admitPilotRuntimeCapsV1({profile,graph,manifest,plan:b,costEnvelope}));
 const c=structuredClone(costEnvelope);c.quantities.s3Gets=9999;assert.throws(()=>admitPilotRuntimeCapsV1({profile,graph,manifest,plan,costEnvelope:c}));
});
