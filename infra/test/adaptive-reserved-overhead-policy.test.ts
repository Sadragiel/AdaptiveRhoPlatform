import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {adaptiveControllerCost,validateReservedOverheadPolicy} from '../lib/adaptive-controller-scope.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
import {preparationFixture} from './fixtures/adaptive-preparation.js';
import {signal,clock} from './fixtures/adaptive-scientific.js';
const policy=(cost:any)=>({SchemaVersion:'14B.reserved-overhead-policy.1',FixedReservedMicroUsd:cost.fixedMicroUsd,
 MaximumMicroUsd:cost.maximumMicroUsd,EvidenceHash:cost.evidenceHash});
const run=(f:Awaited<ReturnType<typeof preparationFixture>>)=>prepareAdaptiveScientificCampaign(f.body,f.options,f.spec,f.ports,f.processor,signal,clock);

test('policy is bound to full cost evidence; host never discounts reservation',async()=>{
 const {scope,state}=await controllerFixture();(state as any).Bounds={ReservedOverheadPolicy:policy(scope.cost)};
 (state.Campaign.Starts as any[]).push({ReservedMicroUsd:100,TaskStopped:true,Outcome:2});
 assert.equal(adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,2),230);
 (state as any).Bounds.ReservedOverheadPolicy.EvidenceHash='sha256:'+'a'.repeat(64);
 assert.throws(()=>adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,2),/frozen cost evidence/);
});
for(const [name,change]of Object.entries<(p:any)=>void>({negative:p=>p.FixedReservedMicroUsd=-1,
 fractional:p=>p.FixedReservedMicroUsd=1.2,total:p=>p.FixedReservedMicroUsd=p.MaximumMicroUsd,
 mismatch:p=>p.FixedReservedMicroUsd++,cap:p=>p.MaximumMicroUsd++,oldEvidence:p=>p.EvidenceHash='sha256:'+'a'.repeat(64),
 version:p=>p.SchemaVersion='unknown',extra:p=>p.Refund=true}))
 test('untrusted policy rejected before source reads: '+name,async()=>{
  const f=await preparationFixture(),p=policy(f.spec.cost);change(p);f.spec.initial.bounds.ReservedOverheadPolicy=p;
  f.processor=async()=>{assert.fail('invalid policy reached C# process');};
  assert.throws(()=>validateReservedOverheadPolicy(p,f.spec.cost));await assert.rejects(run(f),/policy|scope fields/);
 });
test('actual C# preparation freezes versioned policy into session and admission intent',async()=>{
 const f=await preparationFixture(),p=policy(f.spec.cost);f.spec.initial.bounds.ReservedOverheadPolicy=p;
 const prepared=await run(f),state=JSON.parse(prepared.artifacts['initial-session.json']);
 assert.deepEqual(state.Bounds.ReservedOverheadPolicy,p);
 assert.deepEqual(JSON.parse(prepared.artifacts['admission-intent.json']).specification.initial.bounds.ReservedOverheadPolicy,p);
 assert.equal(JSON.parse(prepared.manifest).funded,false);
 assert.deepEqual(await run(f),prepared);
});
test('preparation rejects old processor silently dropping opt-in policy',async()=>{
 const f=await preparationFixture();f.spec.initial.bounds.ReservedOverheadPolicy=policy(f.spec.cost);
 const processor=f.processor;f.processor=async(...args)=>{const result=JSON.parse(await processor(...args));delete result.State.Bounds.ReservedOverheadPolicy;return JSON.stringify(result);};
 await assert.rejects(run(f),/changed frozen/);
});
test('archived pre-repair sessions keep canonical bytes and hashes with new C# runtime',async()=>{
 const f=await preparationFixture();
 for(const file of ['pending.json','scaled.json','session.json']){
  const saved=JSON.parse(await readFile(resolve(__dirname,'../../artifacts/step14b/adaptive-controller-local-1789649388477',file),'utf8'));
  const response=JSON.parse(await f.processor(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'inspect',State:saved}),signal));
  assert.equal(JSON.stringify(response.State),JSON.stringify(saved));assert.equal(response.Replayed,true);
 }
});
test('eight reports require at least ten-second interval for the sixty-second task',async()=>{
 const f=await preparationFixture();f.spec.maximumSamples=8;f.spec.progressIntervalMilliseconds=9999;
 await assert.rejects(run(f),/telemetry cap/);
 f.spec.progressIntervalMilliseconds=10000;
 f.spec.initial.bounds.ReservedOverheadPolicy=policy(f.spec.cost);
 const output=await run(f);assert.equal(JSON.parse(output.artifacts['gateway-scope.json']).maximumSamples,8);
});
