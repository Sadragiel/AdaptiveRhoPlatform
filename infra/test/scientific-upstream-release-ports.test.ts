import test from 'node:test';import assert from 'node:assert/strict';
import {advanceReleaseTransaction,releaseHash} from '../lib/adaptive-release-transaction.js';
import {reviewScientificUpstreamRelease} from '../lib/scientific-upstream-release-review.js';
import {composeScientificUpstreamRelease} from '../scripts/support/scientific-upstream-release-ports.js';
import {adaptiveReleaseCliRequest} from '../scripts/support/adaptive-release-aws-session.js';
import {upstreamReleaseSimulator,upstreamReleasePhases,syntheticAccount} from './fixtures/scientific-upstream-release.js';
import {adoptAdaptivePublishedInputs} from '../lib/adaptive-published-inputs.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {readFileSync,readdirSync} from 'node:fs';import {resolve,join} from 'node:path';
type Sim=ReturnType<typeof upstreamReleaseSimulator>;type Step=ReturnType<Sim['begin']>;
const run=(sim:Sim,s:Step,mode:'execute'|'prepare'|'reconcile'='execute')=>advanceReleaseTransaction(s.plan,sim.journal,s.ports(),mode,mode==='reconcile'?undefined:releaseHash(s.plan));
async function prior(phase:typeof upstreamReleasePhases[number]){const sim=upstreamReleaseSimulator();
  for(const name of upstreamReleasePhases){const step=sim.begin(name);if(name===phase)return {sim,step};assert.equal((await run(sim,step)).status,'complete');}
  throw Error('missing phase');}

test('five-phase connected release adopts observed nonconsecutive versions, retains old snapshots and never starts workloads',async()=>{
  const sim=upstreamReleaseSimulator();
  for(const phase of upstreamReleasePhases){const s=sim.begin(phase),result=await run(sim,s);assert.equal(result.status,'complete');assert.equal(result.awsWrites,3);
    const before=sim.calls.length;assert.equal((await run(sim,s,'reconcile')).status,'already-complete');assert.equal(sim.calls.length,before);}
  assert.equal(sim.observed.validator.functions.Validator.function.Configuration.Version,'19');
  assert.equal(sim.observed.finalizer.functions.Finalizer.function.Configuration.Version,'37');
  assert(sim.observed.companion.workflows.ScientificV2FinalizerCompanion.stateMachineArn.endsWith(':73'));
  for(const [kind,version] of Object.entries({Controller:'49',Observer:'53',Dispatcher:'59'}))assert.equal(sim.observed['registered-upstream-hosts'].functions[kind].function.Configuration.Version,version);
  assert(sim.observed['upstream-workflows'].workflows.ScientificV2ObserverWorkflow.stateMachineArn.endsWith(':71'));
  assert(sim.observed['upstream-workflows'].workflows.ScientificV2LaunchWorkflow.stateMachineArn.endsWith(':67'));
  for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher'])assert.equal(sim.state.template.Resources['ScientificV2'+kind+'Function'].Properties.ReservedConcurrentExecutions,0);
  assert(!sim.calls.some(x=>/invoke|run-task|start-execution|put-role|delete/.test(x.op)));
  assert(!JSON.stringify(sim.saved).includes('DO-NOT-SAVE'));assert(!JSON.stringify(sim.saved).includes(syntheticAccount));
});
for(const phase of upstreamReleasePhases)test(phase+': both previews/full template are enforced, including hidden dependent changes',async()=>{
  const {sim,step}=await prior(phase),view=step.views();
  assert.equal(reviewScientificUpstreamRelease(step.raw.before,step.c.projection,view,view,step.c.projection.template).reviewPassed,true);
  for(const mutate of [(v:any)=>v.Changes.push(v.Changes[0]),(v:any)=>v.Changes[0].ResourceChange.Action='Remove',
    (v:any)=>v.Changes[0].ResourceChange.Scope=['Metadata'],(v:any)=>v.Changes[0].ResourceChange.Details=[{Target:{Attribute:'Properties',Name:'Role',RequiresRecreation:'Never'}}],
    (v:any)=>v.NextToken='MORE',(v:any)=>v.Changes[0].ResourceChange.Replacement='True']){
    const bad=structuredClone(view);mutate(bad);assert.throws(()=>reviewScientificUpstreamRelease(step.raw.before,step.c.projection,view,bad,step.c.projection.template));}
  assert.throws(()=>reviewScientificUpstreamRelease(step.raw.before,step.c.projection,view,view,{...step.c.projection.template,Metadata:{EXTRA:true}}));
  sim.state.fault='extra-change';await assert.rejects(run(sim,step));assert(!sim.state.executed);assert(!sim.records.has(phase+'/complete'));
});
function passiveWorkflowDependency(id:string){return {Type:'Resource',ResourceChange:{LogicalResourceId:id,
  ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{
    Target:{Attribute:'Properties',Name:'Definition',Path:'/Properties/Definition',RequiresRecreation:'Never'},Evaluation:'Static',ChangeSource:'DirectModification'}]}};}
for(const phase of upstreamReleasePhases)test(phase+': accepts only passive unchanged workflow Definition reevaluation outside primary effects',async()=>{
  const {step}=await prior(phase),all=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'],
    ids=all.filter(id=>![...step.c.effects.added,...step.c.effects.modified,...step.c.effects.retainedReplacements].includes(id));
  assert(ids.length>0);const standard=step.views(),detailed=structuredClone(standard);
  for(const view of [standard,detailed])view.Changes.push(...ids.map(passiveWorkflowDependency));
  assert.equal(reviewScientificUpstreamRelease(step.raw.before,step.c.projection,standard,detailed,step.c.projection.template).reviewPassed,true);
  const ordinary=step.views(),detailedOnly=structuredClone(ordinary);detailedOnly.Changes.push(...ids.map(passiveWorkflowDependency));
  assert.equal(reviewScientificUpstreamRelease(step.raw.before,step.c.projection,ordinary,detailedOnly,step.c.projection.template).reviewPassed,true);
});
for(const phase of upstreamReleasePhases)test(phase+': rejects semantic, replacement, foreign and partial passive workflow effects',async()=>{
  const {step}=await prior(phase),all=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'],
    ids=all.filter(id=>![...step.c.effects.added,...step.c.effects.modified,...step.c.effects.retainedReplacements].includes(id));
  const add=(s:any,d:any)=>{for(const v of [s,d])v.Changes.push(...ids.map(passiveWorkflowDependency));};
  const mutations=[(s:any,d:any)=>{add(s,d);d.Changes.at(-1).ResourceChange.Details[0].Target.Name='RoleArn';},
    (s:any,d:any)=>{add(s,d);s.Changes.at(-1).ResourceChange.Replacement='True';},
    (s:any,d:any)=>{add(s,d);s.Changes.at(-1).ResourceChange.Details[0].ChangeSource='ResourceReference';},
    (s:any,d:any,p:any)=>{add(s,d);p.template.Resources[ids[0]].Properties.TimeoutSeconds=(p.template.Resources[ids[0]].Properties.TimeoutSeconds??0)+1;},
    (s:any,d:any)=>{add(s,d);s.Changes.push(passiveWorkflowDependency('ScientificV2ObserverWorkflow'));}];
  if(ids.length>1)mutations.push((s:any)=>s.Changes.push(passiveWorkflowDependency(ids[0])));
  for(const mutate of mutations){const standard=step.views(),detailed=structuredClone(standard),projection=structuredClone(step.c.projection);mutate(standard,detailed,projection);
    assert.throws(()=>reviewScientificUpstreamRelease(step.raw.before,projection,standard,detailed,projection.template));}
});
for(const phase of ['companion','upstream-workflows'] as const)test(phase+': explicit retained replacement required in both views and old workflow readback',async()=>{
  const {sim,step}=await prior(phase),view=step.views();assert(step.c.effects.retainedReplacements.length>0);
  const old=step.c.effects.retainedReplacements.map(id=>step.raw.beforeInventory[id].physicalId);
  for(const mutate of [(v:any)=>v.ResourceChange.PolicyAction='ReplaceAndDelete',(v:any)=>v.ResourceChange.Replacement='False',
    (v:any)=>v.ResourceChange.Details[0].Target.Name='StateMachineArn',(v:any)=>v.ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.ResourceChange.Details=v.ResourceChange.Details.filter((d:any)=>d.Target.Name!=='Description')]){
    const bad=structuredClone(view);mutate(bad.Changes.find((x:any)=>x.ResourceChange.ResourceType==='AWS::StepFunctions::StateMachineVersion'));
    assert.throws(()=>reviewScientificUpstreamRelease(step.raw.before,step.c.projection,view,bad,step.c.projection.template));}
  assert.equal((await run(sim,step)).status,'complete');for(const arn of old){assert(sim.immutable.has(arn));assert(sim.calls.some(x=>x.op==='stepfunctions:describe-state-machine'&&x.input.stateMachineArn===arn));}
  for(const id of step.c.effects.retainedReplacements)assert.notEqual(sim.state.inventory[id].physicalId,step.raw.beforeInventory[id].physicalId);
});
for(const phase of upstreamReleasePhases)test(phase+': all affected old versions need immutable snapshots',async()=>{
  const {step}=await prior(phase),bad=structuredClone(step.raw);delete bad.retained[Object.keys(bad.retained)[0]];assert.throws(()=>composeScientificUpstreamRelease(bad),/incomplete retained/);
});
for(const phase of ['finalizer','companion','registered-upstream-hosts','upstream-workflows'] as const)test(phase+': predecessor observations must match actual CFN version IDs',async()=>{
  const {step}=await prior(phase),bad=structuredClone(step.raw),r:any=bad.recipe;
  const observed=r.validator??r.finalizer??r.observations.controller;observed.function.Configuration.FunctionArn=observed.function.Configuration.FunctionArn.replace(/:\d+$/,':999');
  assert.throws(()=>composeScientificUpstreamRelease(bad));
});
for(const phase of ['validator','registered-upstream-hosts','upstream-workflows'] as const)
  for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])test(phase+': lost '+op+' response never resends the accepted write',async()=>{
    const {sim,step}=await prior(phase);sim.calls.length=0;sim.state.lostAck=op;await assert.rejects(run(sim,step),/lost acknowledgement/);
    assert.equal(sim.calls.at(-1)?.op,op);await run(sim,step,'reconcile');await run(sim,step);
    assert.equal(sim.calls.filter(x=>x.op===op).length,1);assert(sim.records.has(phase+'/complete'));
  });
for(const op of ['lambda:get-function','lambda:get-function-concurrency','stepfunctions:describe-state-machine','cloudformation:execute-change-set'])test('AccessDenied '+op+' stops upstream phase immediately',async()=>{
  const {sim,step}=await prior('companion');sim.state.fault=op;await assert.rejects(run(sim,step),/AccessDenied/);assert.equal(sim.calls.at(-1)?.op,op);assert(!sim.records.has('companion/complete'));
});
for(const fault of ['active-before','retained-drift'])test('live preflight rejects '+fault+' without a new mutation',async()=>{
  const {sim,step}=await prior('validator');sim.state.fault=fault;await assert.rejects(run(sim,step));assert(!sim.calls.some(x=>x.op==='s3:put-object'));
});
for(const fault of ['wrong-new-version','latest-drift','physical-drift'])test('qualified function readback rejects '+fault,async()=>{
  const {sim,step}=await prior('validator');sim.state.fault=fault;await assert.rejects(run(sim,step));assert(sim.state.executed);assert(!sim.records.has('validator/complete'));
});
test('qualified workflow readback must match full definition after update',async()=>{
  const {sim,step}=await prior('companion');sim.state.fault='workflow-drift';await assert.rejects(run(sim,step));assert(!sim.records.has('companion/complete'));
});
test('registered host profile cannot claim a different observed companion or validator scope',async()=>{
  const {step}=await prior('registered-upstream-hosts');
  for(const mutate of [(r:any)=>r.profile.completion.companionVersionArn=r.profile.completion.companionVersionArn.replace(/:\d+$/,':999'),
    (r:any)=>r.profile.scopeHash=releaseHash('foreign'),(r:any)=>r.profile.campaignId='v2-foreign']){
    const bad=structuredClone(step.raw);mutate(bad.recipe);assert.throws(()=>composeScientificUpstreamRelease(bad));}
});
test('snapshots used in plan hashes omit ephemeral Lambda download URLs',async()=>{
  const {step}=await prior('registered-upstream-hosts');assert(!JSON.stringify(step.c.input).includes('DO-NOT-SAVE'));
  const other=structuredClone(step.raw);for(const v of Object.values(other.retained))v.Code.Location='https://example.invalid/changed';
  assert.equal(composeScientificUpstreamRelease(other).inputHash,step.c.inputHash);
});
test('read-only workflow description is allowed, workflow execution is not',()=>{
  assert(adaptiveReleaseCliRequest('stepfunctions:describe-state-machine',{stateMachineArn:'test'}, {},true).args.includes('describe-state-machine'));
  assert.throws(()=>adaptiveReleaseCliRequest('stepfunctions:start-execution',{}, {},true));
});
test('actual frozen image/ZIP publication bytes feed all five phase adapters without republishing or invented ZIP versions',async()=>{
  const root=resolve(__dirname,'../../artifacts/step14b'),dir=join(root,'adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329'),
    json=(path:string)=>JSON.parse(readFileSync(path,'utf8')),complete=json(join(dir,'complete.json')),
    approved=json(join(root,'adaptive-upstream-publication-preflight-3bae0320-1e50-4c5a-a90b-5015b6ab242c/local-pins.json')).objects,
    manifest=json(join(root,'adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/manifest.json'));
  const adopted=adoptAdaptivePublishedInputs({complete,approved,image:{tag:'step14b-adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03',
    digest:'sha256:ac673a8075167f3acb07ada0a80f2664d29c658d68f3640dd3fd0251231a8548',configDigest:'sha256:c369a68b8a99b270c804c152605bc8f019c4f89c4124820c98c55727817091fd'},
    sourceBytes:Object.fromEntries(approved.map((o:any)=>[o.name,readFileSync(join(root,o.file))])),
    downloaded:Object.fromEntries(approved.map((o:any)=>{const m=json(join(dir,readdirSync(dir).find(n=>n.startsWith(o.name+'-download-')&&n.endsWith('.json'))!));
      return [o.name,{versionId:m.version_id,bytes:readFileSync(join(dir,m.file))}];}))});
  assert.equal(contentHash(readFileSync(join(root,'adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/package/validator-scope.json'))),manifest.scopeHash);
  const codes=Object.fromEntries(Object.entries(adopted.zips).map(([k,z])=>[k,{...z,bucket:`cdk-hnb659fds-assets-${syntheticAccount}-us-east-1`}])) as any;
  const sim=upstreamReleaseSimulator({target:{campaignId:manifest.campaign,configurationHash:manifest.configurationHash,scopeHash:manifest.scopeHash,
    validatorImageDigest:adopted.image.digest},codes});
  for(const phase of upstreamReleasePhases)assert.equal((await run(sim,sim.begin(phase))).status,'complete');
  for(const kind of ['controller','observer','dispatcher'])assert.equal(sim.state.template.Resources['ScientificV2'+kind[0].toUpperCase()+kind.slice(1)+'Function'].Properties.Code.S3ObjectVersion,
    adopted.zips[kind].versionId);
  assert.equal(adopted.freshness,'HISTORICAL_PUBLICATION_ONLY');assert.equal(adopted.deploymentAuthorized,false);
  assert(!sim.calls.some(x=>x.op.startsWith('ecr:'))); // all cloud responses above are local simulation, not live acceptance
});
