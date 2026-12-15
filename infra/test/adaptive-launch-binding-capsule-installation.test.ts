import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {join,resolve} from 'node:path';
import {buildActiveLaunchBindingCapsuleAdoptionBoundary,buildActiveLaunchBindingFreshCapsuleBoundary,buildLaunchBindingCapsuleInstallationBoundary,buildLaunchBindingFreshCapsuleBoundary,launchBindingCapsuleInstallationPhases} from '../scripts/support/adaptive-launch-binding-capsule-installation.js';
import {inspectActiveBindingBaseline} from '../scripts/support/adaptive-binding-release-ports.js';

const root=resolve(__dirname,'../..'),packetPath=join(root,'artifacts/pre-pilot/adaptive-release-execution-cutover-launch-resolution-recovery-proposal-c2709528-0c2f-470e-82f4-5a40dd737d5d/packet.json'),
 journal=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-execution-cutover-launch-binding-resolution-recovery-20260928215932/journal'),
 read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
function fixture(){const packet=read(packetPath),capsulePlan=read(join(journal,'auxiliary-launch-capsule--plan.json')),
 capsuleReceipt=read(join(journal,'auxiliary-launch-capsule--complete.json'));
 return {packet,capsulePlan,capsuleReceipt,run:(overrides:any={})=>buildLaunchBindingCapsuleInstallationBoundary({
  historicalDependencies:packet.run.historicalDependencies,existingAuxiliaryAdoptions:packet.run.auxiliaryAdoptions,
  capsulePlan,capsuleReceipt,expectedCapsulePayloadHash:'sha256:a2ce9e76bfa74663c0c22ebaa7623e54c6799530016862a23ba6992beea35d53',
  expectedCapsulePlanHash:'sha256:56833f68b0a195470e1f3ece5e2c048dc2f671c5d8ebf423d2ed89d2880bec9f',...overrides})};}

test('constructs the exact four-phase boundary and no-write auxiliary adoption set',()=>{
 const value=fixture().run();assert.deepEqual(value.phases,[...launchBindingCapsuleInstallationPhases]);
 assert.deepEqual(Object.keys(value.externalDependencies).sort(),['controller-binding','upstream-iam']);
 assert(!Object.hasOwn(value.historicalDependencies,'launch-binding'));
 assert.deepEqual(Object.keys(value.historicalDependencies).sort(),['companion','controller-binding','disabled-hosts','finalizer','registered-upstream-hosts','upstream-iam','upstream-workflows','validator','worker-image'].sort());
 assert.deepEqual(Object.keys(value.auxiliaryAdoptions).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
});
test('rejects changed capsule bytes, plan binding, or missing historical boundary',()=>{
 {const f=fixture(),capsuleReceipt=structuredClone(f.capsuleReceipt);capsuleReceipt.payloadHash='sha256:'+'0'.repeat(64);assert.throws(()=>f.run({capsuleReceipt}),/payload changed/);}
 {const f=fixture();assert.throws(()=>f.run({expectedCapsulePlanHash:'sha256:'+'0'.repeat(64)}),/plan changed/);}
 {const f=fixture(),historicalDependencies=structuredClone(f.packet.run.historicalDependencies);delete historicalDependencies['upstream-iam'];assert.throws(()=>f.run({historicalDependencies}),/historical dependency missing/);}
});
test('fresh-capsule boundary keeps only the two existing no-write auxiliary adoptions',()=>{
 const f=fixture(),value=buildLaunchBindingFreshCapsuleBoundary({historicalDependencies:f.packet.run.historicalDependencies,
  existingAuxiliaryAdoptions:f.packet.run.auxiliaryAdoptions});
 assert.deepEqual(value.phases,[...launchBindingCapsuleInstallationPhases]);
 assert.deepEqual(Object.keys(value.externalDependencies).sort(),['controller-binding','upstream-iam']);
 assert.deepEqual(Object.keys(value.auxiliaryAdoptions).sort(),['scientific-launch-plan','scientific-upstream-routing']);
 assert(!Object.hasOwn(value.historicalDependencies,'launch-binding'));
});
test('active boundary selects only launch renewal and binds the completed four-phase chain',()=>{
 const activePacket=read(join(root,'artifacts/pre-pilot/adaptive-upstream-activation-review-only-adoption-proposal-0a5b0709-5fee-4f83-90d1-d6840999ff70/packet.json')),
  activeJournal=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-upstream-activation-review-only-adoption-20261005103534/journal'),
  upstreamActivation={schemaVersion:'14B.historical-release-dependency.1' as const,phase:'upstream-activation' as const,
   plan:read(join(activeJournal,'upstream-activation--plan.json')),completion:read(join(activeJournal,'upstream-activation--complete.json'))},
  existing=structuredClone(activePacket.run.auxiliaryAdoptions);delete existing['launch-capsule'];
 const options={historicalDependencies:activePacket.run.historicalDependencies,upstreamActivation,existingAuxiliaryAdoptions:existing,
  diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  launchRoleDriftEvidenceHash:'sha256:5d1d6ff72449cdac4a19a7b1aa323d5c96fe8c89af6e330fa8029d95b65f59d0'},
  value=buildActiveLaunchBindingFreshCapsuleBoundary(options);
 assert.deepEqual(value.phases,['launch-binding']);assert.deepEqual(Object.keys(value.externalDependencies).sort(),['controller-binding','upstream-iam']);
 assert.deepEqual(Object.keys(value.activeBaseline.chain),['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
 assert.deepEqual(value.activeBaseline.expectedScientificConcurrency,{validator:1,finalizer:1,controller:1,observer:1,dispatcher:1});
 const changedConcurrency=structuredClone(value.activeBaseline);(changedConcurrency.expectedScientificConcurrency as any).observer=0;
 assert.throws(()=>inspectActiveBindingBaseline(changedConcurrency));
 const changedEvidence=structuredClone(value.activeBaseline);changedEvidence.launchRoleDriftEvidenceHash='sha256:'+'0'.repeat(64);
 assert.throws(()=>inspectActiveBindingBaseline(changedEvidence));
 const bad=structuredClone(options);bad.upstreamActivation.plan.dependencyReceipts['parent-cutover']='sha256:'+'0'.repeat(64);
 assert.throws(()=>buildActiveLaunchBindingFreshCapsuleBoundary(bad));
});

test('active boundary accepts only an exact completed post-activation watchdog overlay',()=>{
 const activePacket=read(join(root,'artifacts/pre-pilot/adaptive-upstream-activation-review-only-adoption-proposal-0a5b0709-5fee-4f83-90d1-d6840999ff70/packet.json')),
  activeJournal=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-upstream-activation-review-only-adoption-20261005103534/journal'),
  completion=read(join(root,'artifacts/step14b/adaptive-watchdog-lambda-single-manifest-recovery-live-20261008140848/10-completion.json')),
  upstreamActivation={schemaVersion:'14B.historical-release-dependency.1' as const,phase:'upstream-activation' as const,
   plan:read(join(activeJournal,'upstream-activation--plan.json')),completion:read(join(activeJournal,'upstream-activation--complete.json'))},
  existing=structuredClone(activePacket.run.auxiliaryAdoptions);delete existing['launch-capsule'];
 const options={historicalDependencies:activePacket.run.historicalDependencies,upstreamActivation,existingAuxiliaryAdoptions:existing,
  diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  launchRoleDriftEvidenceHash:'sha256:5d1d6ff72449cdac4a19a7b1aa323d5c96fe8c89af6e330fa8029d95b65f59d0',
  postActivationOverlay:{schemaVersion:'14B.watchdog-post-activation-overlay.1' as const,
   diagnosticEvidenceHash:'sha256:92607b4d3f946a549c2caf3adc98387a2ecfa4faf3a504ae087a78beb693d0ff',
   priorTemplateHash:upstreamActivation.completion.templateHash,currentTemplateHash:completion.templateHash,
   completionHash:'sha256:9caf55b29bc2aed0e8ebb848aed17d6774175ca5347b7328248ed9745f49f901',completion}},
  value=buildActiveLaunchBindingFreshCapsuleBoundary(options);
 assert.equal(value.activeBaseline.postActivationOverlay?.currentTemplateHash,completion.templateHash);
 const changed=structuredClone(value.activeBaseline);changed.postActivationOverlay!.completion.watchdogVersion='7';
 assert.throws(()=>inspectActiveBindingBaseline(changed),/completionHash/);
 const disconnected=structuredClone(options);disconnected.postActivationOverlay.priorTemplateHash='sha256:'+'0'.repeat(64);
 assert.throws(()=>buildActiveLaunchBindingFreshCapsuleBoundary(disconnected));
});

test('active capsule adoption binds the exact stopped publication without resuming its intent',()=>{
 const activePacket=read(join(root,'artifacts/pre-pilot/adaptive-upstream-activation-review-only-adoption-proposal-0a5b0709-5fee-4f83-90d1-d6840999ff70/packet.json')),
  activeJournal=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-upstream-activation-review-only-adoption-20261005103534/journal'),
  stoppedJournal=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-technical-e2e-20261006091352/journal'),
  upstreamActivation={schemaVersion:'14B.historical-release-dependency.1' as const,phase:'upstream-activation' as const,
   plan:read(join(activeJournal,'upstream-activation--plan.json')),completion:read(join(activeJournal,'upstream-activation--complete.json'))},
  existing=structuredClone(activePacket.run.auxiliaryAdoptions);
 delete existing['launch-capsule'];
 const capsulePlan=read(join(stoppedJournal,'auxiliary-launch-capsule--plan.json')),
  capsuleReceipt=read(join(stoppedJournal,'auxiliary-launch-capsule--complete.json')),
  options={historicalDependencies:activePacket.run.historicalDependencies,upstreamActivation,existingAuxiliaryAdoptions:existing,
   diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
   launchRoleDriftEvidenceHash:'sha256:5d1d6ff72449cdac4a19a7b1aa323d5c96fe8c89af6e330fa8029d95b65f59d0',capsulePlan,capsuleReceipt,
   expectedCapsulePlanHash:'sha256:6710732f912fcb77b3ab893aa2f82a16afb390821afb87ed9bc9f8c4adfcbd83',
   expectedCapsulePayloadHash:'sha256:502de440fd1b2d1a79ce7ff9a1fddbff1e7803b247e522a53958be190b355091',
   expectedCapsuleIdentityHash:'sha256:19c5023fc47782d654a364b572954d1aadfa01650f9fade410aee1d821d06fae'},
  value=buildActiveLaunchBindingCapsuleAdoptionBoundary(options);
 assert.deepEqual(Object.keys(value.auxiliaryAdoptions).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
 const changed=structuredClone(options);changed.capsuleReceipt.identityHash='sha256:'+'0'.repeat(64);
 assert.throws(()=>buildActiveLaunchBindingCapsuleAdoptionBoundary(changed),/identity changed/);
});
