import test from 'node:test';import assert from 'node:assert/strict';
import {composeAdaptiveReleasePhase,createAdaptiveReleasePhasePorts} from '../scripts/support/adaptive-release-phase-factory.js';
import {bindingSimulator,bindingFixture} from './fixtures/adaptive-binding-release.js';
import {upstreamReleaseSimulator,upstreamReleasePhases} from './fixtures/scientific-upstream-release.js';
import {upstreamIamSimulator} from './fixtures/scientific-upstream-iam-release.js';
import {executionCutoverSimulator} from './fixtures/adaptive-execution-cutover.js';
import {finalCutoverSimulator} from './fixtures/adaptive-final-cutover.js';
import {advanceReleaseTransaction,releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {composeRuntimeRelease} from '../scripts/support/adaptive-runtime-release-ports.js';
test('unified factory agrees with both runtime composers using retained task identities',async()=>{
  const f=await executionCutoverSimulator(),initial=bindingFixture(false),oldProfile=adaptiveRegistryDeployment(initial.plan.profile),newProfile=structuredClone(oldProfile),
    newWorkerImage=releaseHash('SYNTHETIC_FACTORY_WORKER');newProfile.runtime.imageDigest=newWorkerImage;newProfile.runtime.taskSeconds=120;
  newProfile.runtime.taskDefinition=newProfile.runtime.taskDefinition.replace(/:\d+$/,':71');newProfile.runtimeInventoryHash=releaseHash('SYNTHETIC_INVENTORY');
  const input={...f.input,before:initial.before,beforeInventory:structuredClone(initial.beforeInventory),beforeTask:f.input.worker,oldWorkerImage:oldProfile.runtime.imageDigest,newWorkerImage,oldProfile,newProfile,
    oldHostImage:f.input.hostImage,newHostImage:releaseHash('SYNTHETIC_FACTORY_HOST'),observedWorker:{taskDefinition:newProfile.runtime.taskDefinition,imageDigest:newWorkerImage,oldRevisionActive:true as const,launchAuthorized:false as const}};
  const first=composeAdaptiveReleasePhase('worker-image',input);assert.equal(first.templateHash,releaseHash(composeRuntimeRelease('worker-image',input).phase.template));
  const second=structuredClone(input);second.before=first.template;second.beforeInventory.AdaptiveWorkerTask.physicalId=newProfile.runtime.taskDefinition;
  assert.equal(composeAdaptiveReleasePhase('disabled-hosts',second).templateHash,releaseHash(composeRuntimeRelease('disabled-hosts',second).phase.template));
});
test('unified factory agrees with five observed upstream composers',async()=>{
  const f=upstreamReleaseSimulator();for(const phase of upstreamReleasePhases){const s=f.begin(phase),c=composeAdaptiveReleasePhase(phase,s.raw);assert.equal(c.inputHash,s.plan.inputHash);assert.equal(c.templateHash,s.plan.templateHash);
    await advanceReleaseTransaction(s.plan,f.journal,s.ports(),'execute',releaseHash(s.plan));}
});
test('unified factory agrees with both binding adapters and refuses mismatched recipes',async()=>{
  const f=bindingSimulator();for(const phase of ['controller-binding','launch-binding'] as const){const s=f.begin(phase),c=composeAdaptiveReleasePhase(phase,s.input);assert.equal(c.templateHash,s.plan.templateHash);await s.run();}
  assert.throws(()=>composeAdaptiveReleasePhase('launch-binding',f.initial));
});
test('unified factory binds IAM and all final adapter inputs; activation gates cannot be omitted',async()=>{
  const iam=await upstreamIamSimulator();assert.equal(composeAdaptiveReleasePhase('upstream-iam',iam.input).inputHash,iam.plan.inputHash);
  const exec=await executionCutoverSimulator();assert.equal(composeAdaptiveReleasePhase('execution-cutover',exec.input).templateHash,exec.plan.templateHash);
  assert.throws(()=>createAdaptiveReleasePhasePorts(exec.plan,exec.input,{} as any));
  const f=await finalCutoverSimulator();for(const phase of ['parent-cutover','upstream-activation'] as const){const s=f.begin(phase);assert.equal(composeAdaptiveReleasePhase(phase,s.input).templateHash,s.plan.templateHash);
    assert.throws(()=>createAdaptiveReleasePhasePorts(s.plan,s.input,{} as any));await s.run();}
});
test('factory cannot route an unknown phase',()=>assert.throws(()=>composeAdaptiveReleasePhase('unknown' as never,{} as any)));
