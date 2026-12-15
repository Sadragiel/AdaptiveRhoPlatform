import test from 'node:test';import assert from 'node:assert/strict';
import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseStaticBoundary,hydrateAdaptiveReleaseProductionPins,validateAdaptiveReleaseExecutionPacket} from '../scripts/support/adaptive-release-execution-packet.js';

function packet(){
 const account='000000000000',directories={journal:'artifacts/pre-pilot/release-state/journal',inputs:'artifacts/pre-pilot/release-state/inputs',evidence:'artifacts/pre-pilot/release-state/evidence'},
  timing={decisionBase64:Buffer.from('{}').toString('base64'),priorBase64:Buffer.from('{}').toString('base64'),operatingBase64:Buffer.from('{}').toString('base64')},
  pins:any={runtime:{marker:'runtime',timingDecision:structuredClone(timing)},upstream:{marker:'upstream'},upstreamIam:{marker:'iam'},binding:{marker:'binding',timingDecision:structuredClone(timing)},execution:{marker:'execution'},parentExecutionTimeoutSeconds:125},
  milestones:any={schemaVersion:'14B.adaptive-release-milestone-source.2',account},runBase:any={maximumPolls:20,intervalMilliseconds:5000,phases:[...adaptiveReleasePhases],externalDependencies:{},historicalDependencies:{}};
 const boundary={pins,milestones,run:runBase,directories},manifest:any={schemaVersion:'14B.adaptive-release-approval-manifest.1',phases:[...adaptiveReleasePhases],staticInputHash:releaseHash(boundary)},manifestHash=releaseHash(manifest),
  group:any={schemaVersion:'14B.adaptive-release-group.1',approvalId:'TEST',issuedAt:1,expiresAt:2,approvedInventoryHash:manifestHash,initialStackHashes:{}};
 return {schemaVersion:'14B.adaptive-release-execution-packet.1' as const,account,proposalManifestHash:manifestHash,run:{...runBase,manifest,group},pins,milestones,directories};
}
test('execution packet binds every static production input',()=>{
 const p=packet();assert.deepEqual(validateAdaptiveReleaseExecutionPacket(p as any),p);
 const changed=structuredClone(p);changed.pins.runtime.marker='changed';
 assert.throws(()=>validateAdaptiveReleaseExecutionPacket(changed as any),/approved static input boundary/);
});
test('packet timing evidence is JSON-safe and hydrated without changing bytes',()=>{
 const p=packet(),pins=hydrateAdaptiveReleaseProductionPins(p.pins as any);
 assert.equal(Buffer.from(pins.runtime.timingDecision.decision).toString('utf8'),'{}');
 const bad=structuredClone(p);bad.pins.binding.timingDecision.decisionBase64=Buffer.from('{ }').toString('base64');
 bad.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(bad as any));bad.proposalManifestHash=releaseHash(bad.run.manifest);
 bad.run.group.approvedInventoryHash=bad.proposalManifestHash;
 assert.throws(()=>validateAdaptiveReleaseExecutionPacket(bad as any),/timing evidence differ/);
});
test('static boundary excludes approval-window group but includes poll policy',()=>{
 const p=packet(),a=adaptiveReleaseStaticBoundary(p as any),changed=structuredClone(p);
 changed.run.group.approvalId='OTHER';assert.deepEqual(adaptiveReleaseStaticBoundary(changed as any),a);
 changed.run.maximumPolls++;assert.notEqual(releaseHash(adaptiveReleaseStaticBoundary(changed as any)),releaseHash(a));
});
test('execution packet permits an exact ordered continuation subset only when manifest and boundary agree',()=>{
 const p=packet(),selected=adaptiveReleasePhases.slice(2),external={'disabled-hosts':{schemaVersion:'14B.external-release-dependency.1',phase:'disabled-hosts',
  installedTemplateHash:releaseHash('installed'),readbackHash:releaseHash('readback'),approvalEvidenceHash:releaseHash('approval')}};
 p.run.phases=selected;p.run.externalDependencies=external;p.run.manifest.phases=selected;p.run.manifest.maximumCloudFormationWrites=selected.length*3;
 p.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(p as any));p.proposalManifestHash=releaseHash(p.run.manifest);
 p.run.group.approvedInventoryHash=p.proposalManifestHash;assert.deepEqual(validateAdaptiveReleaseExecutionPacket(p as any),p);
 const mismatched=structuredClone(p);mismatched.run.manifest.phases=adaptiveReleasePhases;
 mismatched.proposalManifestHash=releaseHash(mismatched.run.manifest);mismatched.run.group.approvedInventoryHash=mismatched.proposalManifestHash;
 assert.throws(()=>validateAdaptiveReleaseExecutionPacket(mismatched as any),/manifest phases/);
});
test('execution packet binds an in-progress adoption into its immutable static boundary',()=>{
 const p:any=packet(),prior:any={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-iam',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',
  approvalId:'OLD',issuedAt:0,expiresAt:1,inputHash:releaseHash('i'),templateHash:releaseHash('t'),baselineHash:releaseHash('b'),otherStackHash:releaseHash('o'),
  reviewedEffectsHash:releaseHash('e'),dependencyReceipts:{'upstream-workflows':releaseHash('d')}},pub:any={operation:'publish-template',planHash:releaseHash(prior),previousHash:prior.templateHash},
  pubAck:any={intentHash:releaseHash(pub),proofHash:releaseHash('pp'),identityHash:releaseHash('pi')},create:any={operation:'create-change-set',planHash:releaseHash(prior),previousHash:releaseHash(pubAck)},
  createAck:any={intentHash:releaseHash(create),proofHash:releaseHash('cp'),identityHash:releaseHash('ci')},pins:any={priorPlanHash:releaseHash(prior),publicationIntentHash:releaseHash(pub),
   publicationAckHash:releaseHash(pubAck),createChangeSetIntentHash:releaseHash(create),createChangeSetAckHash:releaseHash(createAck),
   changeSetName:'step14b-upstream-iam-'+releaseHash(prior).slice(7,39),changeSetIdentityHash:createAck.identityHash};
 p.run.inProgressAdoptions={'upstream-iam':{schemaVersion:'14B.in-progress-release-adoption.1',phase:'upstream-iam',priorPlan:prior,publicationIntent:pub,publicationAck:pubAck,
  createChangeSetIntent:create,createChangeSetAck:createAck,pins}};p.run.group.issuedAt=2;p.run.group.expiresAt=3;
 p.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(p));p.proposalManifestHash=releaseHash(p.run.manifest);p.run.group.approvedInventoryHash=p.proposalManifestHash;
 assert.deepEqual(validateAdaptiveReleaseExecutionPacket(p),p);const changed=structuredClone(p);changed.run.inProgressAdoptions['upstream-iam'].pins.changeSetIdentityHash=releaseHash('wrong');
 changed.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(changed));changed.proposalManifestHash=releaseHash(changed.run.manifest);changed.run.group.approvedInventoryHash=changed.proposalManifestHash;
 assert.throws(()=>validateAdaptiveReleaseExecutionPacket(changed));
});
test('execution packet reconstructs the exact review-only upstream activation hash transition',()=>{
 const p:any=packet(),prior:any={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-activation',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',
  approvalId:'OLD-ACTIVATION',issuedAt:0,expiresAt:1,inputHash:releaseHash('ai'),templateHash:releaseHash('at'),baselineHash:releaseHash('ab'),otherStackHash:releaseHash('ao'),
  reviewedEffectsHash:releaseHash('old-review'),dependencyReceipts:{'parent-cutover':releaseHash('parent')}},renewed=releaseHash('new-review'),
  pub:any={operation:'publish-template',planHash:releaseHash(prior),previousHash:prior.templateHash},
  pubAck:any={intentHash:releaseHash(pub),proofHash:releaseHash('app'),identityHash:releaseHash('api')},
  create:any={operation:'create-change-set',planHash:releaseHash(prior),previousHash:releaseHash(pubAck)},
  createAck:any={intentHash:releaseHash(create),proofHash:releaseHash('acp'),identityHash:releaseHash('aci')},pins:any={priorPlanHash:releaseHash(prior),
   publicationIntentHash:releaseHash(pub),publicationAckHash:releaseHash(pubAck),createChangeSetIntentHash:releaseHash(create),createChangeSetAckHash:releaseHash(createAck),
   changeSetName:'step14b-upstream-activation-'+releaseHash(prior).slice(7,39),changeSetIdentityHash:createAck.identityHash};
 p.run.inProgressAdoptions={'upstream-activation':{schemaVersion:'14B.review-only-in-progress-release-adoption.1',phase:'upstream-activation',priorPlan:prior,
  publicationIntent:pub,publicationAck:pubAck,createChangeSetIntent:create,createChangeSetAck:createAck,pins,
  reviewOnly:{diagnosticEvidenceHash:releaseHash('diagnostic'),priorReviewedEffectsHash:prior.reviewedEffectsHash,renewedReviewedEffectsHash:renewed}}};
 p.run.group.issuedAt=2;p.run.group.expiresAt=3;p.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(p));
 p.proposalManifestHash=releaseHash(p.run.manifest);p.run.group.approvedInventoryHash=p.proposalManifestHash;
 assert.deepEqual(validateAdaptiveReleaseExecutionPacket(p),p);
 const changed=structuredClone(p);changed.run.inProgressAdoptions['upstream-activation'].reviewOnly.priorReviewedEffectsHash=releaseHash('changed');
 changed.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(changed));changed.proposalManifestHash=releaseHash(changed.run.manifest);
 changed.run.group.approvedInventoryHash=changed.proposalManifestHash;assert.throws(()=>validateAdaptiveReleaseExecutionPacket(changed));
});
