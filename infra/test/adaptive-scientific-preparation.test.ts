import assert from 'node:assert/strict';
import test from 'node:test';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {preparationFixture} from './fixtures/adaptive-preparation.js';
import {signal,clock} from './fixtures/adaptive-scientific.js';
const run=(f:Awaited<ReturnType<typeof preparationFixture>>)=>prepareAdaptiveScientificCampaign(f.body,f.options,f.spec,f.ports,f.processor,signal,clock);
test('real C# creates a fully linked UNFUNDED preparation; no grant row or launch',async()=>{
 const f=await preparationFixture(),prepared=await run(f),manifest=JSON.parse(prepared.manifest),a=prepared.artifacts,
  intent=JSON.parse(a['admission-intent.json']),controller=JSON.parse(a['controller-scope.json']),gateway=JSON.parse(a['gateway-scope.json']),watchdog=JSON.parse(a['watchdog-scope.json']);
 assert.equal(manifest.funded,false);assert.equal(intent.launchAuthorized,false);assert.equal(intent.requiresFreshFinancialApproval,true);
 assert.equal(controller.grantHash,gateway.grantHash);assert.equal(controller.grantHash,watchdog.campaigns[0].grantHash);
 assert.equal(controller.grantHash,contentHash(Buffer.from(a['admission-intent.json'])));
 assert.equal(JSON.parse(a['initial-session.json']).Revision,0);assert.equal(Object.hasOwn(intent,'pk'),false);
 for(const [name,pin]of Object.entries<any>(manifest.inventory)){assert.equal(pin.sha256,contentHash(Buffer.from(a[name as keyof typeof a])));assert.equal(pin.bytes,Buffer.byteLength(a[name as keyof typeof a]));}
 assert.equal(controller.initialSessionHash,contentHash(Buffer.from(a['initial-session.json'])));assert.ok(Object.isFrozen(a));
 assert.deepEqual(await run(f),prepared); // No random identity or implicit funding/time mutation.
});
for(const [label,mutate]of Object.entries<(x:any)=>void>({unbounded:x=>x.spec.deadline=5000,expired:x=>x.spec.deadline=1001,
 parentDeadline:x=>{x.snapshot.state.deadline=1500;},foreignRevision:x=>x.spec.runtime.codeRevision='c'.repeat(40),
 extra:x=>x.spec.fund=true,unknownBounds:x=>x.spec.initial.bounds.AllowLaunch=true,
 workers:x=>x.spec.initial.maximumWorkers=3,incompletePartitions:x=>x.spec.initial.maximumStarts=1,
 sampleCap:x=>x.spec.maximumSamples=16,unboundedCost:x=>x.spec.cost.maximumMicroUsd=1,
 schedulerLifetime:x=>x.spec.scheduler.workflowTimeoutSeconds=200,schedulerDeadline:x=>x.spec.scheduler.workflowTimeoutSeconds=1000,
 latest:x=>x.spec.controller.functionVersion='$LATEST',sameParent:x=>x.spec.campaign=x.snapshot.registration.campaignId,
 unknownVersion:x=>x.spec.watchdog.functionVersion='1\n',foreignGateway:x=>x.spec.gateway.urlDomain='evil.example'}))
 test('preparation refuses '+label,async()=>{const f=await preparationFixture();mutate(f);await assert.rejects(run(f));});
test('watchdog retains supplied existing campaigns, forbids replacing the same campaign',async()=>{
 const f=await preparationFixture(),previous={campaign:'previous',grantHash:'sha256:'+'1'.repeat(64),initialSessionHash:'sha256:'+'2'.repeat(64),runtime:f.spec.runtime};
 f.spec.watchdog.existingCampaigns=[previous];const output=await run(f);assert.deepEqual(JSON.parse(output.artifacts['watchdog-scope.json']).campaigns[0],previous);
 previous.campaign=f.spec.campaign;await assert.rejects(run(f));
});
test('source/parent change during actual controller preparation refuses output',async()=>{
 const f=await preparationFixture(),p=f.processor;f.processor=async(...args)=>{const out=await p(...args);f.snapshot.revision++;return out;};await assert.rejects(run(f),/source changed/);
});
test('controller changed parameters or returned used state is not a valid preparation',async()=>{
 for(const kind of ['parameter','revision']){const f=await preparationFixture(),p=f.processor;
  f.processor=async(...args)=>{const o=JSON.parse(await p(...args));if(kind==='parameter')o.State.Campaign.Boundary.Plan.Parameters.ExperimentId='foreign';else o.State.Revision=1;return JSON.stringify(o);};
  await assert.rejects(run(f));}
});
