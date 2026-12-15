import test from 'node:test';import assert from 'node:assert/strict';
import {bindAdaptiveReleaseApproval,bindAdaptiveReleaseAuxiliaryApproval,type AdaptiveReleaseApprovalManifest,type AdaptiveReleaseApprovalRecord} from '../lib/adaptive-release-approval.js';
import {releaseHash,type ReleaseTransactionPlan} from '../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseGroupPlan,ReleaseGroupContext} from '../lib/adaptive-release-group.js';
const phases=['worker-image','disabled-hosts'] as const;
function fixture(){
 const manifest:AdaptiveReleaseApprovalManifest={schemaVersion:'14B.adaptive-release-approval-manifest.1',region:'us-east-1',
  stacks:['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'],phases:[...phases],sourceInventoryHash:releaseHash('sources'),
  staticInputHash:releaseHash('inputs'),permissionReadbackHash:releaseHash('permissions'),maximumCloudFormationWrites:6,scheduledWatchdogInvocations:false,
  immutablePublications:['scientific-launch-plan','launch-capsule'],conditionalRegistrations:['scientific-upstream-routing'],maximumTechnicalReservationMicroUsd:167000,automaticRetries:false,
  fundingAuthorized:false,workloadLaunchAuthorized:false};
 const record:AdaptiveReleaseApprovalRecord={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:'LOCAL-APPROVAL-NOT-AUTHORITY',manifestHash:releaseHash(manifest),issuedAt:100,expiresAt:200,deploymentAuthorized:true};
 const group:AdaptiveReleaseGroupPlan={schemaVersion:'14B.adaptive-release-group.1',approvalId:record.approvalId,issuedAt:100,expiresAt:200,
  approvedInventoryHash:record.manifestHash,initialStackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':releaseHash('execution'),'AdaptiveRhoPlatform-dev-ControlPlane':releaseHash('control')}};
 const context={group,phase:'worker-image',stackHashes:group.initialStackHashes,completed:{},completedPlans:{},dependencyReceipts:{},auxiliaryReceipts:{}} as ReleaseGroupContext;
 const plan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'worker-image',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',approvalId:record.approvalId,
  issuedAt:100,expiresAt:200,inputHash:releaseHash('i'),templateHash:releaseHash('t'),baselineHash:releaseHash('b'),otherStackHash:releaseHash('o'),
  reviewedEffectsHash:releaseHash('e'),dependencyReceipts:{}} as ReleaseTransactionPlan;
 return{manifest,record,group,context,plan};
}
test('exact deployment approval authorizes each dependent plan hash but never funding or workload launch',async()=>{const f=fixture(),authorize=bindAdaptiveReleaseApproval(f.group,f.manifest,f.record);
 assert.equal(await authorize(f.context,f.plan),releaseHash(f.plan));assert.equal(f.manifest.fundingAuthorized,false);assert.equal(f.manifest.workloadLaunchAuthorized,false);});
test('approval refuses changed manifest, record, group window and unlisted phase',async()=>{for(const change of [
 (f:any)=>f.manifest.staticInputHash=releaseHash('changed'),(f:any)=>f.record.approvalId='OTHER-APPROVAL',(f:any)=>f.group.expiresAt=201]){const f=fixture();change(f);assert.throws(()=>bindAdaptiveReleaseApproval(f.group,f.manifest,f.record));}
 const f=fixture(),authorize=bindAdaptiveReleaseApproval(f.group,f.manifest,f.record),context={...f.context,phase:'validator' as const},plan={...f.plan,phase:'validator' as const};
 await assert.rejects(authorize(context as any,plan as any));});
test('activation phases require an explicit scheduled watchdog effect',async()=>{const f=fixture();f.manifest.phases=['execution-cutover'];f.manifest.maximumCloudFormationWrites=3;f.record.manifestHash=releaseHash(f.manifest);f.group.approvedInventoryHash=f.record.manifestHash;
 const authorize=bindAdaptiveReleaseApproval(f.group,f.manifest,f.record),context={...f.context,phase:'execution-cutover' as const},plan={...f.plan,phase:'execution-cutover' as const};
 await assert.rejects(authorize(context as any,plan as any),/activation effects/);});
test('the manifest separately authorizes only a declared auxiliary after its exact current or historical predecessor',async()=>{const f=fixture(),completion:any={at:101};f.context.completed['controller-binding']=completion;
 const authorize=bindAdaptiveReleaseAuxiliaryApproval(f.group,f.manifest,f.record),plan:any={schemaVersion:'14B.adaptive-release-auxiliary.1',kind:'launch-capsule',approvalId:f.group.approvalId,afterPhase:'controller-binding',predecessorReceiptHash:releaseHash(completion),payloadHash:releaseHash('payload'),identityHash:releaseHash('identity'),issuedAt:f.group.issuedAt,expiresAt:f.group.expiresAt};
 assert.equal(await authorize(f.context,plan),releaseHash(plan));const historical:any={...f.context,completed:{},historicalCompleted:{'controller-binding':completion}};
 assert.equal(await authorize(historical,plan),releaseHash(plan));await assert.rejects(authorize({...historical,historicalCompleted:{}} as any,plan),/approved auxiliary predecessor incomplete/);
 await assert.rejects(authorize(f.context,{...plan,afterPhase:'upstream-iam'}));});
