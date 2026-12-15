/** Pure construction and validation of the four-phase continuation that
 * installs an already-published launch capsule. No filesystem or AWS access. */
import assert from 'node:assert/strict';
import {adaptiveReleaseDependencies,releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {ExternalReleaseDependency,HistoricalReleaseDependency} from '../../lib/adaptive-release-group.js';
import {validateAdaptiveReleaseAuxiliaryAdoption,type AdaptiveReleaseAuxiliaryAdoption} from '../../lib/adaptive-release-auxiliary.js';
import {inspectActiveBindingBaseline,type ActiveBindingBaselineProof} from './adaptive-binding-release-ports.js';

export const launchBindingCapsuleInstallationPhases=[
  'launch-binding','execution-cutover','parent-cutover','upstream-activation',
] as const satisfies readonly ReleasePhase[];
export const launchBindingCapsuleInstallationInputs=[
  'controller-binding','registered-upstream-hosts','upstream-iam',
] as const satisfies readonly ReleasePhase[];
export const launchBindingCapsuleInstallationReadbacks=[
  'disabled-hosts','controller-binding',
] as const satisfies readonly ReleasePhase[];
export const activeLaunchBindingRenewalPhases=['launch-binding'] as const satisfies readonly ReleasePhase[];

const compact=(phase:ReleasePhase,value:HistoricalReleaseDependency):ExternalReleaseDependency=>({
  schemaVersion:'14B.external-release-dependency.1',phase,
  installedTemplateHash:value.completion.templateHash,
  readbackHash:releaseHash({qualifiedReadbackHash:value.completion.qualifiedReadbackHash,
    retainedResourceReadbackHash:value.completion.retainedResourceReadbackHash}),
  approvalEvidenceHash:value.completion.planHash,
});

function exactHistoricalAncestry(source:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>,
 roots:readonly ReleasePhase[]){
 const result:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>={},queue=[...roots];
 while(queue.length){const phase=queue.shift()!;if(result[phase])continue;const value=source[phase];
  assert(value,`historical dependency missing: ${phase}`);result[phase]=structuredClone(value);
  assert.deepEqual(Object.keys(value.plan.dependencyReceipts).sort(),[...adaptiveReleaseDependencies[phase]].sort(),
    `historical dependency set changed: ${phase}`);
  queue.push(...adaptiveReleaseDependencies[phase]);
 }
 return result;
}

function baseBoundary(historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>,
 existingAuxiliaryAdoptions:Record<string,AdaptiveReleaseAuxiliaryAdoption>){
 const roots=['controller-binding','upstream-iam'] as const,selected=[...launchBindingCapsuleInstallationPhases];
 for(const phase of selected)for(const dependency of adaptiveReleaseDependencies[phase])if(!selected.includes(dependency as any))
  assert(roots.includes(dependency as any),`unexpected selected-phase external dependency: ${dependency}`);
 const historical=exactHistoricalAncestry(historicalDependencies,roots);
 assert(!historical['launch-binding'],'historical launch-binding would bypass capsule installation');
 const external=Object.fromEntries(roots.map(phase=>[phase,compact(phase,historical[phase]!)])) as Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
 assert.deepEqual(Object.keys(existingAuxiliaryAdoptions).sort(),['scientific-launch-plan','scientific-upstream-routing']);
 return {roots,selected,historical,external};
}

/** Boundary for a fresh transaction that may publish exactly one new capsule
 * before launch-binding. The other two auxiliary milestones are no-write
 * adoptions. */
export function buildLaunchBindingFreshCapsuleBoundary(options:{
 historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
 existingAuxiliaryAdoptions:Record<string,AdaptiveReleaseAuxiliaryAdoption>;
}){
 const value=baseBoundary(options.historicalDependencies,options.existingAuxiliaryAdoptions),
  auxiliaryAdoptions=structuredClone(options.existingAuxiliaryAdoptions);
 return {phases:value.selected,externalDependencies:value.external,historicalDependencies:value.historical,auxiliaryAdoptions};
}

/** A completed activation may renew only the launch capsule binding. The
 * already executed cutovers are immutable proof, never selected phases. */
export function buildActiveLaunchBindingFreshCapsuleBoundary(options:{
 historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
 upstreamActivation:HistoricalReleaseDependency;
 existingAuxiliaryAdoptions:Record<string,AdaptiveReleaseAuxiliaryAdoption>;
  diagnosticEvidenceHash:string;launchRoleDriftEvidenceHash:string;
  postActivationOverlay?:ActiveBindingBaselineProof['postActivationOverlay'];
}){
 const historical=exactHistoricalAncestry(options.historicalDependencies,['controller-binding','upstream-iam']),
  external=Object.fromEntries((['controller-binding','upstream-iam'] as const).map(phase=>[phase,compact(phase,historical[phase]!)])) as Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
 assert.deepEqual(Object.keys(options.existingAuxiliaryAdoptions).sort(),['scientific-launch-plan','scientific-upstream-routing']);
 const chain=Object.fromEntries((['launch-binding','execution-cutover','parent-cutover'] as const).map(phase=>{
   const value=options.historicalDependencies[phase];assert(value,`active baseline dependency missing: ${phase}`);return[phase,structuredClone(value)];}));
 (chain as any)['upstream-activation']=structuredClone(options.upstreamActivation);
 const activeBaseline:ActiveBindingBaselineProof={schemaVersion:'14B.active-binding-baseline.1',diagnosticEvidenceHash:options.diagnosticEvidenceHash,
  launchRoleDriftEvidenceHash:options.launchRoleDriftEvidenceHash,
  expectedConcurrency:{controller:1,gateway:2,watchdog:1,completion:1,launch:1},
  expectedScientificConcurrency:{validator:1,finalizer:1,controller:1,observer:1,dispatcher:1},
  chain:chain as unknown as ActiveBindingBaselineProof['chain'],
  ...(options.postActivationOverlay?{postActivationOverlay:structuredClone(options.postActivationOverlay)}:{})};
 inspectActiveBindingBaseline(activeBaseline);
 return {phases:[...activeLaunchBindingRenewalPhases],externalDependencies:external,historicalDependencies:historical,
  auxiliaryAdoptions:structuredClone(options.existingAuxiliaryAdoptions),activeBaseline};
}

/** Active-baseline renewal with an already-published exact capsule. This is a
 * new transaction boundary; it never acknowledges or resumes the stopped
 * combined journal which produced the capsule receipt. */
export function buildActiveLaunchBindingCapsuleAdoptionBoundary(options:Parameters<typeof buildActiveLaunchBindingFreshCapsuleBoundary>[0]&{
 capsulePlan:AdaptiveReleaseAuxiliaryAdoption['plan'];capsuleReceipt:AdaptiveReleaseAuxiliaryAdoption['receipt'];
 expectedCapsulePlanHash:string;expectedCapsulePayloadHash:string;expectedCapsuleIdentityHash:string;
}){
 const value=buildActiveLaunchBindingFreshCapsuleBoundary(options);
 assert.equal(options.capsulePlan.kind,'launch-capsule');assert.equal(options.capsuleReceipt.kind,'launch-capsule');
 assert.equal(releaseHash(options.capsulePlan),options.expectedCapsulePlanHash,'active capsule plan changed');
 assert.equal(options.capsuleReceipt.planHash,options.expectedCapsulePlanHash,'active capsule receipt plan changed');
 assert.equal(options.capsulePlan.payloadHash,options.expectedCapsulePayloadHash,'active capsule payload changed');
 assert.equal(options.capsuleReceipt.payloadHash,options.expectedCapsulePayloadHash,'active capsule receipt payload changed');
 assert.equal(options.capsulePlan.identityHash,options.expectedCapsuleIdentityHash,'active capsule identity changed');
 assert.equal(options.capsuleReceipt.identityHash,options.expectedCapsuleIdentityHash,'active capsule receipt identity changed');
 assert.equal(options.capsulePlan.predecessorReceiptHash,releaseHash(value.historicalDependencies['controller-binding']!.completion),
  'active capsule controller predecessor changed');
 const capsule=validateAdaptiveReleaseAuxiliaryAdoption({schemaVersion:'14B.adaptive-release-auxiliary-adoption.1',
  plan:structuredClone(options.capsulePlan),receipt:structuredClone(options.capsuleReceipt)}),
  auxiliaryAdoptions={...value.auxiliaryAdoptions,'launch-capsule':capsule};
 assert.deepEqual(Object.keys(auxiliaryAdoptions).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
 return {...value,auxiliaryAdoptions};
}

export function buildLaunchBindingCapsuleInstallationBoundary(options:{
 historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
 existingAuxiliaryAdoptions:Record<string,AdaptiveReleaseAuxiliaryAdoption>;
 capsulePlan:AdaptiveReleaseAuxiliaryAdoption['plan'];capsuleReceipt:AdaptiveReleaseAuxiliaryAdoption['receipt'];
 expectedCapsulePayloadHash:string;expectedCapsulePlanHash:string;
}){
 const value=baseBoundary(options.historicalDependencies,options.existingAuxiliaryAdoptions),historical=value.historical,external=value.external;
 assert.equal(options.capsulePlan.kind,'launch-capsule');assert.equal(options.capsuleReceipt.kind,'launch-capsule');
 assert.equal(options.capsulePlan.payloadHash,options.expectedCapsulePayloadHash,'launch capsule payload changed');
 assert.equal(options.capsuleReceipt.payloadHash,options.expectedCapsulePayloadHash,'launch capsule receipt payload changed');
 assert.equal(releaseHash(options.capsulePlan),options.expectedCapsulePlanHash,'launch capsule plan changed');
 assert.equal(options.capsuleReceipt.planHash,options.expectedCapsulePlanHash,'launch capsule receipt plan changed');
 assert.equal(options.capsulePlan.predecessorReceiptHash,releaseHash(historical['controller-binding']!.completion),
  'launch capsule controller predecessor changed');
 const capsule=validateAdaptiveReleaseAuxiliaryAdoption({schemaVersion:'14B.adaptive-release-auxiliary-adoption.1',
  plan:structuredClone(options.capsulePlan),receipt:structuredClone(options.capsuleReceipt)});
 const auxiliaryAdoptions={...structuredClone(options.existingAuxiliaryAdoptions),'launch-capsule':capsule};
 assert.deepEqual(Object.keys(auxiliaryAdoptions).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
 return {phases:value.selected,externalDependencies:external,historicalDependencies:historical,auxiliaryAdoptions};
}
