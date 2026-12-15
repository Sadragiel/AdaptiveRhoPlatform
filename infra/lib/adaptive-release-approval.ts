/** A user approval is represented as a narrow, immutable release record.  It
 * does not infer authority from a plan file or from the ability to call AWS.
 * Dependent phase plans are materialized from actual readbacks, so the record
 * approves the reviewed inventory and phase/effect manifest, while this
 * evaluator checks every resulting plan against that same group boundary. */
import assert from 'node:assert/strict';
import {adaptiveReleasePhases,releaseHash,type ReleasePhase,type ReleaseTransactionPlan} from './adaptive-release-transaction.js';
import type {AdaptiveReleaseGroupPlan,ReleaseGroupContext} from './adaptive-release-group.js';
import type {AdaptiveReleaseAuxiliaryPlan} from './adaptive-release-auxiliary.js';

const digest=(v:unknown)=>{assert.equal(typeof v,'string');assert.match(v as string,/^sha256:[a-f0-9]{64}$/);};
export interface AdaptiveReleaseApprovalManifest {
  schemaVersion:'14B.adaptive-release-approval-manifest.1';
  region:'us-east-1';stacks:['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'];
  phases:ReleasePhase[];sourceInventoryHash:string;staticInputHash:string;
  permissionReadbackHash:string;
  maximumCloudFormationWrites:number;scheduledWatchdogInvocations:boolean;
  immutablePublications:readonly ['scientific-launch-plan','launch-capsule'];conditionalRegistrations:readonly ['scientific-upstream-routing'];
  maximumTechnicalReservationMicroUsd:167000;automaticRetries:false;
  fundingAuthorized:false;workloadLaunchAuthorized:false;
}
export interface AdaptiveReleaseApprovalRecord {
  schemaVersion:'14B.adaptive-release-approval-record.1';approvalId:string;
  manifestHash:string;issuedAt:number;expiresAt:number;deploymentAuthorized:true;
}
function validateManifest(m:AdaptiveReleaseApprovalManifest){
  assert.deepEqual(Object.keys(m).sort(),['schemaVersion','region','stacks','phases','sourceInventoryHash','staticInputHash','permissionReadbackHash','maximumCloudFormationWrites',
    'scheduledWatchdogInvocations','immutablePublications','conditionalRegistrations','maximumTechnicalReservationMicroUsd','automaticRetries','fundingAuthorized','workloadLaunchAuthorized'].sort());
  assert.equal(m.schemaVersion,'14B.adaptive-release-approval-manifest.1');assert.equal(m.region,'us-east-1');
  assert.deepEqual(m.stacks,['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane']);
  assert(m.phases.length>0&&new Set(m.phases).size===m.phases.length);assert.deepEqual([...m.phases].sort((a,b)=>adaptiveReleasePhases.indexOf(a)-adaptiveReleasePhases.indexOf(b)),m.phases);
  for(const p of m.phases)assert(adaptiveReleasePhases.includes(p));digest(m.sourceInventoryHash);digest(m.staticInputHash);digest(m.permissionReadbackHash);
  assert(Number.isSafeInteger(m.maximumCloudFormationWrites)&&m.maximumCloudFormationWrites===m.phases.length*3);
  assert.equal(typeof m.scheduledWatchdogInvocations,'boolean');assert.equal(m.fundingAuthorized,false);assert.equal(m.workloadLaunchAuthorized,false);
  assert.deepEqual(m.immutablePublications,['scientific-launch-plan','launch-capsule']);assert.deepEqual(m.conditionalRegistrations,['scientific-upstream-routing']);
  assert.equal(m.maximumTechnicalReservationMicroUsd,167000);assert.equal(m.automaticRetries,false);
}
function validateRecord(r:AdaptiveReleaseApprovalRecord){
  assert.deepEqual(Object.keys(r).sort(),['schemaVersion','approvalId','manifestHash','issuedAt','expiresAt','deploymentAuthorized'].sort());
  assert.equal(r.schemaVersion,'14B.adaptive-release-approval-record.1');assert.match(r.approvalId,/^[A-Z][A-Z0-9-]{1,127}$/);digest(r.manifestHash);
  assert(Number.isSafeInteger(r.issuedAt)&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>r.issuedAt&&r.expiresAt-r.issuedAt<=86400);
  assert.equal(r.deploymentAuthorized,true);
}
export function bindAdaptiveReleaseApproval(group:AdaptiveReleaseGroupPlan,manifestRaw:AdaptiveReleaseApprovalManifest,recordRaw:AdaptiveReleaseApprovalRecord){
  const manifest=structuredClone(manifestRaw),record=structuredClone(recordRaw);validateManifest(manifest);validateRecord(record);
  assert.equal(record.manifestHash,releaseHash(manifest),'approval record is not for this manifest');assert.equal(group.approvedInventoryHash,record.manifestHash);
  assert.equal(group.approvalId,record.approvalId);assert.equal(group.issuedAt,record.issuedAt);assert.equal(group.expiresAt,record.expiresAt);
  const selected=new Set(manifest.phases);
  return async(context:ReleaseGroupContext,plan:ReleaseTransactionPlan)=>{
    assert(selected.has(context.phase),'phase is outside approved manifest');assert.equal(plan.phase,context.phase);
    assert.equal(plan.approvalId,record.approvalId);assert.equal(plan.issuedAt,record.issuedAt);assert.equal(plan.expiresAt,record.expiresAt);
    if(['execution-cutover','parent-cutover','upstream-activation'].includes(plan.phase))assert.equal(manifest.scheduledWatchdogInvocations,true,
      'activation effects were not explicitly approved');
    return releaseHash(plan);
  };
}
/** Auxiliary writes use a separate evaluator so a CloudFormation phase hash
 * can never authorize an object publication or a routing-table mutation. */
export function bindAdaptiveReleaseAuxiliaryApproval(group:AdaptiveReleaseGroupPlan,manifestRaw:AdaptiveReleaseApprovalManifest,recordRaw:AdaptiveReleaseApprovalRecord){
  const manifest=structuredClone(manifestRaw),record=structuredClone(recordRaw);validateManifest(manifest);validateRecord(record);
  assert.equal(record.manifestHash,releaseHash(manifest),'approval record is not for this manifest');assert.equal(group.approvedInventoryHash,record.manifestHash);
  assert.equal(group.approvalId,record.approvalId);assert.equal(group.issuedAt,record.issuedAt);assert.equal(group.expiresAt,record.expiresAt);
  return async(context:ReleaseGroupContext,plan:AdaptiveReleaseAuxiliaryPlan)=>{
    assert.equal(plan.approvalId,record.approvalId);assert.equal(plan.issuedAt,record.issuedAt);assert.equal(plan.expiresAt,record.expiresAt);
    const boundary=plan.kind==='scientific-launch-plan'?'release-baseline':plan.kind==='launch-capsule'?'controller-binding':'upstream-iam';assert.equal(plan.afterPhase,boundary);
    if(boundary==='release-baseline')assert.equal(plan.predecessorReceiptHash,releaseHash({group:context.group,selected:adaptiveReleasePhases,external:{}}));
    else {const receipt=context.completed[boundary]??context.historicalCompleted[boundary];assert(receipt,'approved auxiliary predecessor incomplete');
      assert.equal(plan.predecessorReceiptHash,releaseHash(receipt));}
    if(plan.kind==='scientific-launch-plan')assert(manifest.immutablePublications.includes('scientific-launch-plan'));
    else if(plan.kind==='launch-capsule')assert(manifest.immutablePublications.includes('launch-capsule'));
    else assert(manifest.conditionalRegistrations.includes('scientific-upstream-routing'));
    return releaseHash(plan);
  };
}
