/** Pure validation for the production execution packet. It deliberately owns
 * no approval/readiness creation and performs no filesystem or AWS calls. */
import assert from 'node:assert/strict';
import {adaptiveReleasePhases,releaseHash,validateReleaseInProgressAdoption} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseProductionRun} from './adaptive-release-production-runner.js';
import type {AdaptiveReleaseProductionPins} from './adaptive-release-production-observer.js';
import type {AdaptiveReleaseMilestoneSource} from './adaptive-release-production-milestones.js';
import type {AdaptiveRuntimeRenewalPins} from './adaptive-runtime-phase-observer.js';
import type {AdaptiveBindingPins} from './adaptive-binding-phase-observer.js';
import {adaptiveReleaseAuxiliaryKinds,validateAdaptiveReleaseAuxiliaryAdoption} from '../../lib/adaptive-release-auxiliary.js';

export interface EncodedAdaptiveTimingDecision {decisionBase64:string;priorBase64:string;operatingBase64:string}
type PacketPins=Omit<AdaptiveReleaseProductionPins,'runtime'|'binding'|'resolveUpstreamProfile'|'resolveLaunchBinding'>&{
 runtime:Omit<AdaptiveRuntimeRenewalPins,'timingDecision'>&{timingDecision:EncodedAdaptiveTimingDecision};
 binding:Omit<AdaptiveBindingPins,'timingDecision'>&{timingDecision:EncodedAdaptiveTimingDecision};
};

export interface AdaptiveReleaseExecutionPacket {
 schemaVersion:'14B.adaptive-release-execution-packet.1';account:string;proposalManifestHash:string;
 run:Omit<AdaptiveReleaseProductionRun,'account'|'mode'|'approval'|'readiness'|'pins'|'journalDirectory'|'inputDirectory'|'evidenceDirectory'>;
 pins:PacketPins;milestones:AdaptiveReleaseMilestoneSource;
 directories:{journal:string;inputs:string;evidence:string};
}
function decodeTiming(raw:EncodedAdaptiveTimingDecision){
 assert.deepEqual(Object.keys(raw).sort(),['decisionBase64','operatingBase64','priorBase64']);
 const decode=(value:string)=>{assert.equal(typeof value,'string');assert.match(value,/^[A-Za-z0-9+/]+={0,2}$/);const bytes=Buffer.from(value,'base64');
  assert(bytes.length>1&&bytes.length<=1_000_000);assert.equal(bytes.toString('base64'),value);JSON.parse(bytes.toString('utf8'));return bytes;};
 return {decision:decode(raw.decisionBase64),prior:decode(raw.priorBase64),operating:decode(raw.operatingBase64)};
}
export function hydrateAdaptiveReleaseProductionPins(raw:PacketPins):AdaptiveReleaseProductionPins{
 const pins=structuredClone(raw),runtimeTiming=decodeTiming(pins.runtime.timingDecision),bindingTiming=decodeTiming(pins.binding.timingDecision);
 assert.deepEqual(runtimeTiming,bindingTiming,'runtime and binding timing evidence differ');
 return {...pins,runtime:{...pins.runtime,timingDecision:runtimeTiming},binding:{...pins.binding,timingDecision:bindingTiming}};
}
export function adaptiveReleaseStaticBoundary(packet:Pick<AdaptiveReleaseExecutionPacket,'pins'|'milestones'|'run'|'directories'>){
 return {pins:packet.pins,milestones:packet.milestones,run:{maximumPolls:packet.run.maximumPolls,
  intervalMilliseconds:packet.run.intervalMilliseconds,phases:packet.run.phases??adaptiveReleasePhases,
  externalDependencies:packet.run.externalDependencies??{},...(packet.run.historicalDependencies?{historicalDependencies:packet.run.historicalDependencies}:{}),
  ...(packet.run.inProgressAdoptions?{inProgressAdoptions:packet.run.inProgressAdoptions}:{}),
  ...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})},directories:packet.directories};
}
export function validateAdaptiveReleaseExecutionPacket(raw:AdaptiveReleaseExecutionPacket){
 const p=structuredClone(raw);assert.deepEqual(Object.keys(p).sort(),['schemaVersion','account','proposalManifestHash','run','pins','milestones','directories'].sort());
 assert.equal(p.schemaVersion,'14B.adaptive-release-execution-packet.1');assert.match(p.account,/^\d{12}$/);
 const selected=p.run.phases??adaptiveReleasePhases;
 assert.equal(p.proposalManifestHash,releaseHash(p.run.manifest));assert.deepEqual(p.run.manifest.phases,selected,
  'manifest phases differ from the exact execution selection');
 assert.equal(p.run.group.approvedInventoryHash,p.proposalManifestHash);assert.equal(p.milestones.account,p.account);
 for(const [phase,adoption] of Object.entries(p.run.inProgressAdoptions??{})){assert(selected.includes(phase as any),'adoption phase is outside packet');
  const renewed={...adoption.priorPlan,approvalId:p.run.group.approvalId,issuedAt:p.run.group.issuedAt,expiresAt:p.run.group.expiresAt};
  if(adoption.schemaVersion==='14B.review-only-in-progress-release-adoption.1')renewed.reviewedEffectsHash=adoption.reviewOnly.renewedReviewedEffectsHash;
  validateReleaseInProgressAdoption(renewed,adoption);}
 assert(Object.keys(p.run.inProgressAdoptions??{}).length<=1,'only one bounded in-progress adoption is supported');
 for(const [kind,adoption] of Object.entries(p.run.auxiliaryAdoptions??{})){assert(adaptiveReleaseAuxiliaryKinds.includes(kind as any),'unknown auxiliary adoption');
  assert.equal(validateAdaptiveReleaseAuxiliaryAdoption(adoption as any).plan.kind,kind,'auxiliary adoption kind mismatch');}
 assert.deepEqual(Object.keys(p.directories).sort(),['evidence','inputs','journal']);
 assert.equal(p.run.manifest.staticInputHash,releaseHash(adaptiveReleaseStaticBoundary(p)),'execution packet differs from approved static input boundary');
 hydrateAdaptiveReleaseProductionPins(p.pins);
 assert(Number.isSafeInteger(p.run.maximumPolls)&&p.run.maximumPolls>=1&&p.run.maximumPolls<=600);
 assert(Number.isSafeInteger(p.run.intervalMilliseconds)&&p.run.intervalMilliseconds>=1000&&p.run.intervalMilliseconds<=30000);
 return p;
}
