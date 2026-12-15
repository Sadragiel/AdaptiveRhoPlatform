import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {adoptApprovedAdaptiveTiming,projectApprovedAdaptiveRuntimeTiming,projectApprovedAdaptivePreparationTiming,
  approvedAdaptiveBudgetDraft,inspectApprovedAdaptiveLaunchTiming,type AdaptiveTimingDecisionInputs} from '../lib/adaptive-approved-timing.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {adaptiveHostReleaseEnvironment,adaptiveReleaseHosts} from '../lib/adaptive-host-release-template.js';
import {patchAdaptiveWorkerImage,patchAdaptiveRuntimeHosts,reviewAdaptiveRuntimeRenewal} from '../lib/adaptive-runtime-renewal.js';
import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {allocateAdaptiveAdmissionBudget} from '../lib/adaptive-admission-budget.js';
import {adaptiveControllerCost} from '../lib/adaptive-controller-scope.js';
import {preparationFixture} from './fixtures/adaptive-preparation.js';
import {signal,clock} from './fixtures/adaptive-scientific.js';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {adaptiveLaunchDeploymentCapsule} from '../lib/adaptive-launch-capsule.js';
import {adaptiveControllerDeploymentDefinition,type AdaptiveControllerDeployment} from '../lib/adaptive-controller-deployment.js';
import {adaptiveControllerCompletionWorkflow} from '../lib/adaptive-controller-completion-workflow.js';
import {inspectAdaptiveLaunchBindingCapsule} from '../lib/adaptive-operational-binding.js';

const root=resolve(__dirname,'../..'),hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),account='000000000000';
export function timingInputs():AdaptiveTimingDecisionInputs {const read=(file:string)=>readFileSync(resolve(root,'configs',file));return {
  decision:read('adaptive-technical-envelope-6x120-20260917.json'),prior:read('adaptive-technical-envelope.json'),operating:read('adaptive-operating-budget-review-20260917.json')};}
test('versioned decision adopts ONLY six-start/120s change, keeping historical hashes and science',()=>{
  const i=timingInputs(),before=Object.fromEntries(Object.entries(i).map(([k,v])=>[k,Buffer.from(v)])),r=adoptApprovedAdaptiveTiming(i),old=JSON.parse(Buffer.from(i.prior).toString());
  assert.deepEqual(i,before);assert.equal(r.decision.adaptive.maximumWorkerStarts,6);assert.equal(r.decision.timing.dispatchDeadlineSeconds,120);
  assert.deepEqual(r.decision.science,old.science);assert.deepEqual(r.decision.acceptance,old.acceptance);
  assert.equal(r.requiresUserEnvelopeDecision,false);assert.equal(r.scenario.modelMicroUsd,150990);
  assert.equal(r.scenario.cost.perStartMicroUsd,3780);assert.equal(r.scenario.combinedReserveMicroUsd,999440);
  assert.equal(r.fullFinancialReviewPassed,false);assert.equal(r.deploymentAuthorized,false);assert.equal(r.launchAuthorized,false);
});
for(const [name,mutate]of Object.entries<(c:any)=>void>({
  starts:c=>c.adaptive.maximumWorkerStarts=7,deadline:c=>c.timing.dispatchDeadlineSeconds=121,
  cadence:c=>c.timing.progressIntervalMilliseconds=10000,stopGrace:c=>c.timing.stopGraceSeconds=60,
  science:c=>c.science.maximumFieldBits=12,concurrency:c=>c.adaptive.maximumConcurrentWorkers=3,
  reports:c=>c.adaptive.maximumTelemetrySamplesPerWorker=9,budget:c=>c.finance.maximumCombinedReserveMicroUsd=1000001,
  forcedScaling:c=>c.acceptance.requiresObservedOneToTwoTransition=true,authority:c=>c.deploymentAuthorized=true,
  unknown:c=>c.allowSyntheticRun=true,oldHash:c=>c.supersedesEnvelopeHash=hash('OTHER'),
}))test('decision rejects '+name,()=>{const i=timingInputs(),c=JSON.parse(Buffer.from(i.decision).toString());mutate(c);i.decision=Buffer.from(JSON.stringify(c));assert.throws(()=>adoptApprovedAdaptiveTiming(i));});
test('historical bytes cannot be silently rewritten or reinterpreted',()=>{
  for(const key of ['prior','operating'] as const){const i=timingInputs();i[key]=Buffer.concat([i[key],Buffer.from(' ')]);assert.throws(()=>adoptApprovedAdaptiveTiming(i));}
});

function hostFixture(){
  const dir=resolve(root,'artifacts/step14b/adaptive-retained-host-release-20260917');
  const read=(file:string)=>JSON.parse(readFileSync(resolve(dir,file),'utf8').replaceAll('<ACCOUNT_ID>',account));
  const b=read('template.redacted.json'),old=adaptiveRegistryDeployment(read('verified.json').readback.profile),i=timingInputs();
  for(const role of adaptiveReleaseHosts)b.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.Environment=
    {Variables:adaptiveHostReleaseEnvironment(role,old,adaptiveHostReleasePin.platform)};
  const projected=projectApprovedAdaptiveRuntimeTiming(old,i),next=projected.profile;
  // TEST-ONLY physical revision and inventory. Production MUST use actual readback.
  next.runtime.taskDefinition=next.runtime.taskDefinition.replace(/:\d+$/,':47');next.runtime.imageDigest=hash('TEST_NEW_WORKER');next.runtimeInventoryHash=hash('TEST_RENEWED_INVENTORY');
  const receipt={taskDefinition:next.runtime.taskDefinition,imageDigest:next.runtime.imageDigest,oldRevisionActive:true,launchAuthorized:false},
    task=patchAdaptiveWorkerImage(b,hash(b),account,old.runtime.imageDigest,next.runtime.imageDigest),host=hash('TEST_NEW_HOST');
  return {b,old,next,receipt,task,host,i};
}
test('deadline host renewal is opt-in, retained and changes only four disabled host environments/code and versions',()=>{
  const f=hostFixture(),args=[f.task.template,hash(f.task.template),f.old,f.next,adaptiveHostReleasePin.platform,f.host,f.receipt] as const;
  assert.throws(()=>patchAdaptiveRuntimeHosts(...args));const r=patchAdaptiveRuntimeHosts(...args,f.i),restored=structuredClone(r.template);
  assert.equal(r.requiresBoundSixStartLaunchSpecification,true);assert.equal(r.timingDecisionHash,contentHash(f.i.decision));
  assert.equal(r.modified.length,4);assert.equal(r.added.length,4);
  for(const id of r.modified){assert.equal(r.template.Resources[id].Properties.ReservedConcurrentExecutions,0);restored.Resources[id]=f.task.template.Resources[id];}
  for(const id of r.added){assert.equal(r.template.Resources[id].DeletionPolicy,'Retain');assert.equal(r.template.Resources[id].UpdateReplacePolicy,'Retain');delete restored.Resources[id];}
  assert.deepEqual(restored,f.task.template);assert.equal(r.launchAuthorized,false);
  for(const role of adaptiveReleaseHosts){const name='Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function',env=r.template.Resources[name].Properties.Environment.Variables;
    assert.deepEqual(env,adaptiveHostReleaseEnvironment(role,f.next,f.host));}
  const view={ChangeSetId:'TEST_ONLY',StackId:'TEST_ONLY',StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:[
    ...r.modified.map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::Lambda::Function',Action:'Modify',Replacement:'False',Scope:['Properties'],
      Details:['Code','Environment'].map(Name=>({Target:{Attribute:'Properties',Name,RequiresRecreation:'Never'}}))}})),
    ...r.added.map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::Lambda::Version',Action:'Add'}}))]};
  assert.equal(reviewAdaptiveRuntimeRenewal(view,view,r.template,r).reviewPassed,true);
  const bad=structuredClone(view);bad.Changes[0].ResourceChange.Action='Remove';assert.throws(()=>reviewAdaptiveRuntimeRenewal(view,bad,r.template,r));
});
for(const [name,mutate]of Object.entries<(f:ReturnType<typeof hostFixture>)=>void>({
  grace:f=>f.next.runtime.stopGraceSeconds=31,network:f=>f.next.runtime.securityGroupId='sg-'+'f'.repeat(17),
  taskTime:f=>f.next.runtime.taskSeconds=121,campaign:f=>f.next.parentCampaign='v2-OTHER',
  inventory:f=>f.next.runtimeInventoryHash=f.old.runtimeInventoryHash,unretained:f=>delete f.task.template.Resources.AdaptiveWorkerTask.UpdateReplacePolicy,
}))test('timing renewal rejects unrelated '+name,()=>{const f=hostFixture();mutate(f);assert.throws(()=>patchAdaptiveRuntimeHosts(f.task.template,hash(f.task.template),f.old,f.next,adaptiveHostReleasePin.platform,f.host,f.receipt,f.i));});

async function scientific(){const f=await preparationFixture();f.spec.initial.maximumStarts=8;f.spec.deadline=2500;
  f.spec.scheduler={intervalSeconds:30,taskTimeoutSeconds:125,workflowTimeoutSeconds:1335};
  const i=timingInputs(),draft=projectApprovedAdaptivePreparationTiming(f.spec,i);
  return {...f,i,draft};}
test('real C# preparation binds six-start plan,120s runtime,8reports/20s and exact unrefunded admission reserve',async()=>{
  const f=await scientific(),s=f.draft.specification,prepared=await prepareAdaptiveScientificCampaign(f.body,f.options,s,f.ports,f.processor,signal,clock),a=prepared.artifacts,
    state=JSON.parse(a['initial-session.json']),scope=JSON.parse(a['controller-scope.json']),gateway=JSON.parse(a['gateway-scope.json']),watchdog=JSON.parse(a['watchdog-scope.json']);
  assert.equal(state.Campaign.Boundary.Plan.MaximumTotalStarts,6);assert.equal(state.Campaign.Boundary.Plan.MaximumConcurrentWorkers,2);
  assert.equal(state.Campaign.PerStartReserveMicroUsd,3780);assert.equal(state.Campaign.MaximumReservedMicroUsd,167000);
  assert.equal(state.Campaign.Boundary.Plan.Parameters.WorkerCount,1);assert.equal(state.Telemetry.Policy.MaximumAgeMilliseconds,50000);
  assert.equal(state.Telemetry.Policy.AlignmentToleranceMilliseconds,f.spec.initial.telemetryPolicy.AlignmentToleranceMilliseconds);
  for(const v of [scope.runtime,gateway.identity.runtime,watchdog.campaigns[0].runtime])assert.deepEqual(v,s.runtime);
  assert.equal(scope.maximumStarts,6);assert.equal(scope.maximumSamples,8);assert.equal(gateway.maximumSamples,8);assert.equal(gateway.progressIntervalMilliseconds,20000);
  assert.equal(scope.progressIntervalMilliseconds,20000);assert.equal(s.cost.fixedMicroUsd,119118);
  assert.equal(adaptiveControllerCost(scope,a['initial-session.json'],contentHash(Buffer.from(a['initial-session.json'])),0),120267);
  const rates={id:'SYNTHETIC_LOCAL_TIME_ONLY_NOT_AWS_RATES',validUntilEpochSeconds:3000,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2};
  const budget=approvedAdaptiveBudgetDraft(f.i,s,1000,rates),allocation=allocateAdaptiveAdmissionBudget(budget,scope,832440,1001);
  assert.equal(allocation.modelMinimumMicroUsd,150990);assert.equal(allocation.combinedReservedMicroUsd,999440);
  assert.equal(allocation.workerSecondsPerStart,210);assert.equal(allocation.workerMinimumMicroUsd,22680);assert.equal(allocation.refundMicroUsd,0);
  assert.equal(allocation.billingVerified,false);assert.equal(allocation.launchAuthorized,false);assert.equal(JSON.parse(prepared.manifest).funded,false);
  for(const bad of [{...budget,rates:{...rates,validUntilEpochSeconds:2000}},
    {...budget,rates:{...rates,cpuMicroUsdPerSecond:13}}, {...budget,otherServices:{...budget.otherServices,network:100000}}])
    assert.throws(()=>allocateAdaptiveAdmissionBudget(bad,scope,832440,1001));
  const wrong=structuredClone(scope);wrong.maximumStarts=8;assert.throws(()=>adaptiveControllerCost(wrong,a['initial-session.json'],scope.initialSessionHash,0));
});
test('projection preserves scientific controls/deadline/identities, no financial or run authority',async()=>{
  const f=await scientific(),before=structuredClone(f.spec),r=projectApprovedAdaptivePreparationTiming(f.spec,f.i),s=r.specification;
  assert.deepEqual(f.spec,before);assert.equal(r.launchAuthorized,false);assert.equal(r.financialPass,false);
  for(const k of ['campaign','deadline','runtimeInventoryHash','validatorSourceHash','controller','gateway','watchdog','scheduler'] as const)assert.deepEqual(s[k],f.spec[k]);
  for(const k of ['logicalPartitions','workerCount','maximumWorkers','batchSize','taskAllocation','restartLimit'] as const)assert.equal(s.initial[k],f.spec.initial[k]);
});
test('real preparation refuses insufficient telemetry coverage and late campaign admission',async()=>{
  const f=await scientific(),s=structuredClone(f.draft.specification);s.progressIntervalMilliseconds=10000;
  await assert.rejects(prepareAdaptiveScientificCampaign(f.body,f.options,s,f.ports,f.processor,signal,clock),/telemetry cap/);
  s.progressIntervalMilliseconds=20000;
  await assert.rejects(prepareAdaptiveScientificCampaign(f.body,f.options,s,f.ports,f.processor,signal,()=>2000),/lifetime envelope/);
});
test('draft rejects bigger worker bounds, unknown telemetry policy and arbitrary source timing',async()=>{
  const f=await scientific();for(const mutate of [(s:any)=>s.initial.maximumStarts=16,(s:any)=>s.runtime.taskSeconds=61,
    (s:any)=>s.initial.maximumWorkers=3,(s:any)=>s.initial.telemetryPolicy.Extra=true,(s:any)=>s.initial.telemetryPolicy.MaximumAgeMilliseconds=61000]){
    const bad=structuredClone(f.spec);mutate(bad);assert.throws(()=>projectApprovedAdaptivePreparationTiming(bad,f.i));}
});

test('new timing reaches launch capsule binding;120s plus old starts/cost/report settings is rejected',async()=>{
  const f=await launchFixture(),e=structuredClone(f.envelope),i=timingInputs();e.specification.initial.maximumStarts=8;
  e.specification.scheduler={intervalSeconds:30,taskTimeoutSeconds:125,workflowTimeoutSeconds:1335};e.specification.deadline=2500;
  e.specification=projectApprovedAdaptivePreparationTiming(e.specification,i).specification;const s=e.specification;
  e.profile.runtime=structuredClone(s.runtime);e.profile.executionEnvironment='aws';
  e.configurationHash=adoptApprovedAdaptiveTiming(i).decision.sourceConfigurationHash;
  e.producerImageDigest=adaptiveHostReleasePin.platform;e.financial.parentReservedMicroUsd=832440;e.financial.maximumAdditionalMicroUsd=167000;
  e.budget=approvedAdaptiveBudgetDraft(i,s,1000,{id:'SYNTHETIC_LOCAL_ONLY',validUntilEpochSeconds:3000,
    cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2});
  e.completionTimeoutSeconds=125;
  const plan:AdaptiveControllerDeployment={schemaVersion:'14B.adaptive-controller-deployment.1',profile:e.profile,completionFunctionArn:e.completionFunctionArn,
    deadline:s.deadline,maximumTicks:s.maximumTicks,costEvidenceHash:s.cost.evidenceHash,maximumMicroUsd:s.cost.maximumMicroUsd,scheduler:s.scheduler,completionTimeoutSeconds:125};
  e.controllerWorkflowHash=hash(adaptiveControllerDeploymentDefinition(plan).definition);
  assert.equal(inspectApprovedAdaptiveLaunchTiming(e,i).staticTimingBindingVerified,true);
  const capsule=(value:typeof e)=>{const {invokerArn,...without}=structuredClone(value),financial=JSON.stringify({syntheticFinancialEvidence:true}),review=JSON.stringify({syntheticServiceReview:true});
    without.financial.evidenceHash=contentHash(Buffer.from(financial));without.financial.serviceBoundsHash=contentHash(Buffer.from(review));
    const raw=JSON.stringify(adaptiveLaunchDeploymentCapsule(without,financial,review)),pin=contentHash(Buffer.from(raw));return {raw,reference:JSON.stringify({
      key:`adaptive-launch/${e.profile.parentCampaign}/${pin.slice(7)}.json`,version:'SYNTHETIC_LOCAL_VERSION',sha256:pin,bytes:Buffer.byteLength(raw)})};};
  const c=capsule(e);assert.throws(()=>inspectAdaptiveLaunchBindingCapsule(plan,e.controllerWorkflowArn,c.reference,c.raw),/six-start decision/);
  const checked=inspectAdaptiveLaunchBindingCapsule(plan,e.controllerWorkflowArn,c.reference,c.raw,adaptiveHostReleasePin.platform,i);
  assert.equal(checked.integrityAndStaticBindingsVerified,true);assert.equal(checked.financialEvidenceVerified,false);assert.equal(checked.launchAuthorized,false);
  for(const mutate of [(x:typeof e)=>x.specification.initial.maximumStarts=8,(x:typeof e)=>x.specification.maximumSamples=9,
    (x:typeof e)=>x.specification.progressIntervalMilliseconds=10000,(x:typeof e)=>x.specification.cost.perStartMicroUsd=2700,
    (x:typeof e)=>x.specification.initial.telemetryPolicy.MaximumAgeMilliseconds=4000,
    (x:typeof e)=>x.budget.otherServices.dynamodb--,(x:typeof e)=>x.budget.lambdas.gateway.calls--,
    (x:typeof e)=>x.financial.parentReservedMicroUsd=800000,(x:typeof e)=>x.specification.maximumTicks=9,
    (x:typeof e)=>x.configurationHash=hash('OTHER_SCIENCE')]){
    const bad=structuredClone(e);mutate(bad);assert.throws(()=>inspectApprovedAdaptiveLaunchTiming(bad,i));
    const c=capsule(bad);assert.throws(()=>inspectAdaptiveLaunchBindingCapsule(plan,e.controllerWorkflowArn,c.reference,c.raw,adaptiveHostReleasePin.platform,i));
  }
});

test('real prepared120s controller workflow exactly matches static deployment with observed-only version slots',async()=>{
  const f=await scientific(),s=f.draft.specification,p=await prepareAdaptiveScientificCampaign(f.body,f.options,s,f.ports,f.processor,signal,clock),
    scope=JSON.parse(p.artifacts['controller-scope.json']),a=s.runtime.cluster.split(':')[4],parent=f.snapshot.registration.campaignId,
    completion=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-completion:31`;
  // Numeric slots below are explicitly synthetic test evidence, never future AWS versions.
  const profile={schemaVersion:'14B.adaptive-registry-profile.1' as const,parentCampaign:parent,adaptiveCampaign:s.campaign,runtime:s.runtime,
    runtimeInventoryHash:s.runtimeInventoryHash,validatorSourceHash:s.validatorSourceHash,executionEnvironment:'aws' as const,
    controller:s.controller,gateway:s.gateway,watchdog:{functionVersion:s.watchdog.functionVersion}},
    plan:AdaptiveControllerDeployment={schemaVersion:'14B.adaptive-controller-deployment.1',profile,completionFunctionArn:completion,deadline:s.deadline,
      maximumTicks:8,costEvidenceHash:s.cost.evidenceHash,maximumMicroUsd:s.cost.maximumMicroUsd,scheduler:s.scheduler,completionTimeoutSeconds:125};
  const dynamic=adaptiveControllerCompletionWorkflow(scope,hash(scope),s.scheduler,{functionArn:completion,parentCampaign:parent,timeoutSeconds:125});
  assert.deepEqual(adaptiveControllerDeploymentDefinition(plan).definition,dynamic.definition);
  assert.equal(dynamic.bounds.maximumInvocations,9);assert.equal(dynamic.bounds.launchAuthorized,false);
});
