/** LOCAL ONLY. Freezes the exact code/static evidence boundary for one grouped
 * approval proposal. It deliberately does not mint an approval record/window,
 * call AWS, publish, deploy, activate, fund or launch. */
import assert from 'node:assert/strict';import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';import {join,resolve,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';import type {AdaptiveReleaseApprovalManifest} from '../lib/adaptive-release-approval.js';
assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),read=(p:string)=>readFileSync(join(root,p)),sourceFiles=[
 'infra/lib/adaptive-release-transaction.ts','infra/lib/adaptive-release-group.ts','infra/lib/adaptive-release-approval.ts','infra/lib/adaptive-release-auxiliary.ts',
 'infra/lib/adaptive-release-readiness.ts',
 'infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-launch-capsule.ts','infra/lib/adaptive-launch-evidence.ts','infra/lib/adaptive-operational-binding.ts',
 'infra/scripts/support/adaptive-release-group-materializer.ts','infra/scripts/support/adaptive-release-production-observer.ts','infra/scripts/support/adaptive-release-milestone-hook.ts',
 'infra/scripts/support/adaptive-release-production-runner.ts',
 'infra/scripts/support/adaptive-release-production-milestones.ts',
 'infra/scripts/support/adaptive-release-execution-packet.ts',
 'infra/scripts/prepare-adaptive-release-execution-proposal-local.ts',
 'infra/scripts/run-adaptive-release-production.ts',
 'infra/scripts/support/adaptive-release-auxiliary-ports.ts','infra/scripts/support/adaptive-release-cfn-transport.ts','infra/scripts/support/adaptive-release-aws-session.ts',
 'infra/scripts/support/adaptive-release-permission-readback.ts','infra/scripts/support/adaptive-release-permission-gate.ts','infra/scripts/support/adaptive-release-file-journal.ts',
 'infra/scripts/prepare-adaptive-acceptance-launch-plan-local.ts'];
const staticFiles=['configs/adaptive-technical-envelope-6x120-20260917.json','configs/adaptive-operating-budget-review-20260917.json',
 'artifacts/step14b/adaptive-runtime-renewal-700baad6-d3a9-4e46-b76d-4cbfa7978fb9/review.json',
 'artifacts/step14b/adaptive-paired-runtime-publication-20260917/readback-6f1c4ca8-fa0f-4f78-beae-571e645b059b/complete.json',
 'artifacts/step14b/adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329/complete.json',
 'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json','artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.local-evidence.json',
 'artifacts/step14b/adaptive-baseline-8df1c468-c333-42ef-a594-3b66f95b7283/complete.json',
 'artifacts/step14b/adaptive-baseline-8df1c468-c333-42ef-a594-3b66f95b7283/ExecutionPlane-template.json',
 'artifacts/step14b/adaptive-baseline-8df1c468-c333-42ef-a594-3b66f95b7283/ControlPlane-template.json',
 'artifacts/step14b/budget-readiness-f6071b54-fe30-4243-9dd9-5abd8dfdcf27/complete.json'];
const hashes=(files:string[])=>Object.fromEntries(files.map(p=>[p,contentHash(read(p))])),sources=hashes(sourceFiles),staticInputs=hashes(staticFiles),permissionPath='artifacts/step14b/adaptive-release-permissions-5dc4d2cc-d163-4aef-9bc3-a11686f05800/evidence.json',permission=JSON.parse(read(permissionPath).toString());
assert.equal(permission.schemaVersion,'14B.adaptive-release-permission-evidence.1');assert.match(permission.permissionReadbackHash,/^sha256:[a-f0-9]{64}$/);
const manifest:AdaptiveReleaseApprovalManifest={schemaVersion:'14B.adaptive-release-approval-manifest.1',region:'us-east-1',stacks:['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'],phases:[...adaptiveReleasePhases],
 sourceInventoryHash:releaseHash(sources),staticInputHash:releaseHash(staticInputs),permissionReadbackHash:permission.permissionReadbackHash,maximumCloudFormationWrites:39,scheduledWatchdogInvocations:true,
 immutablePublications:['scientific-launch-plan','launch-capsule'],conditionalRegistrations:['scientific-upstream-routing'],maximumTechnicalReservationMicroUsd:167000,automaticRetries:false,fundingAuthorized:false,workloadLaunchAuthorized:false};
const proposal={schemaVersion:'14B.adaptive-release-approval-proposal.1',createdAt:new Date().toISOString(),manifest,manifestHash:releaseHash(manifest),sourceFiles:sources,staticFiles:staticInputs,
 permissionEvidence:{path:permissionPath,observedAt:permission.observedAt,hash:permission.permissionReadbackHash},boundedEffects:{cloudFormationPhases:13,maximumCloudFormationWrites:39,maximumAuxiliaryWrites:3,totalMaximumAwsWrites:42,
  scheduledWatchdogInvocations:true,workloadStarts:0,workflowStarts:0,lambdaManualInvocations:0,fundingWrites:0},approvalRecordRequired:true,deployable:false,awsCalls:0,awsWrites:0};
const out=join(root,'artifacts/pre-pilot','adaptive-release-approval-local-'+randomUUID());mkdirSync(out,{recursive:true});writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_APPROVAL_PROPOSAL',directory:relative(root,out),manifestHash:proposal.manifestHash,...proposal.boundedEffects,awsCalls:0,awsWrites:0},null,2));
