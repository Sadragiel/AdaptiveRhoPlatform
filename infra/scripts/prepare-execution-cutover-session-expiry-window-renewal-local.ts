/** LOCAL ONLY. Reissues the four-phase packet after the approved run lost its
 * AWS session too late in the service window. No AWS calls or writes. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {inspectScientificBudgetEvidenceV2} from '../lib/scientific-budget-evidence-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {materializeAdaptiveHistoricalClosure} from './support/adaptive-release-historical-input-materializer.js';
import {buildLaunchBindingFreshCapsuleBoundary,launchBindingCapsuleInstallationInputs,launchBindingCapsuleInstallationReadbacks} from './support/adaptive-launch-binding-capsule-installation.js';

assert.equal(process.argv.length,2,'no arbitrary arguments');
const root=resolve(__dirname,'../..'),priorArg='artifacts/pre-pilot/adaptive-execution-cutover-inactive-retained-window-renewal-proposal-b2b4b038-f818-4923-8a4b-dea639300516/packet.json',
 priorHash='sha256:ec0d5dfdfe7fcf52dd0bc8b003ae8e1752fce4d259e8f37c7503ccf243949e9d',
 priorLive='artifacts/pre-pilot/adaptive-release-live-adaptive-execution-cutover-inactive-retained-lambda-window-renewal-20261002134442',
 budgetDirectory='artifacts/step14b/budget-readiness-70aa726a-e2a4-488a-bb6e-03dc79858e42',
 budgetHash='sha256:0d0f9a3a9f232bcb4ba33b67f91b56097e2297edd80bb9523428374599d199d2',
 expectedSourceInventoryHash='sha256:4c8469d73486d997d5034b42ee895300ff61b356d8bff62cb5dea792e4ebc951';
const absolute=(path:string)=>join(root,path),read=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8')),
 hashFile=(path:string)=>contentHash(readFileSync(absolute(path))),canonical=(value:unknown)=>JSON.stringify(value),
 now=Math.floor(Date.now()/1000),deadline=now+3600,expiresAt=now+10800;
assert.equal(hashFile(priorArg),priorHash);const prior=read(priorArg) as AdaptiveReleaseExecutionPacket;validateAdaptiveReleaseExecutionPacket(prior);
assert(prior.milestones.specification.deadline-now<=900,'prior service window still has sufficient execution time');
const journal=priorLive+'/journal',launchPlan=read(journal+'/launch-binding--plan.json'),launchCompletion=read(journal+'/launch-binding--complete.json'),
 capsulePlan=read(journal+'/auxiliary-launch-capsule--plan.json'),capsuleReceipt=read(journal+'/auxiliary-launch-capsule--complete.json'),
 executionPlan=read(journal+'/execution-cutover--plan.json'),executionPublishAck=read(journal+'/execution-cutover--publish-template-ack.json');
assert.equal(launchCompletion.planHash,releaseHash(launchPlan));assert.equal(launchCompletion.templateHash,launchPlan.templateHash);
assert.equal(launchCompletion.stackStatus,'UPDATE_COMPLETE');assert.equal(launchCompletion.activeResourcesAbsent,true);
assert.equal(capsuleReceipt.planHash,releaseHash(capsulePlan));assert.equal(executionPlan.phase,'execution-cutover');
assert.equal(typeof executionPublishAck.proofHash,'string');
assert(!existsSync(absolute(journal+'/execution-cutover--create-change-set-intent.json')),'execution-cutover change set unexpectedly started');
const budgetEvidence=read(budgetDirectory+'/evidence.json');assert.equal(hashFile(budgetDirectory+'/evidence.json'),budgetHash);
assert.equal(budgetEvidence.awsReadCalls,2);assert.equal(budgetEvidence.awsWrites,0);
const accountBudget=read(budgetDirectory+'/AdaptiveRhoPlatform-Monthly-20USD.json'),devBudget=read(budgetDirectory+'/adaptive-rho-dev-monthly-5usd.json');
const review=(value:any,scope:'account'|'dev')=>{const updated=Math.floor(Date.parse(value?.Budget?.LastUpdatedTime)/1000);
 assert(updated<=now&&now-updated<=48*3600,'48-hour deployment-only Budget exception expired');
 return inspectScientificBudgetEvidenceV2(value,scope,Math.min(now,updated+86400),86400);};
const accountReview=review(accountBudget,'account'),devReview=review(devBudget,'dev');
assert(deadline<accountReview.updatedAt+48*3600&&deadline<devReview.updatedAt+48*3600,'Budget exception cannot cover renewed window');
assert(devReview.actualMicroUsd+832440+167000<=devReview.limitMicroUsd,'dev Budget cannot cover existing reservations');
const existingAuxiliaryAdoptions=structuredClone(prior.run.auxiliaryAdoptions as any);delete existingAuxiliaryAdoptions['launch-capsule'];
const boundary=buildLaunchBindingFreshCapsuleBoundary({historicalDependencies:prior.run.historicalDependencies!,existingAuxiliaryAdoptions});
const packet=structuredClone(prior),approvalId='ADAPTIVE-EXECUTION-CUTOVER-SESSION-EXPIRY-WINDOW-RENEWAL-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`;
packet.pins.binding.controller.deadline=deadline;packet.milestones.parentRegistration.deadline=deadline;
packet.milestones.specification.deadline=deadline;packet.milestones.budget.windowStart=now;packet.milestones.budget.deadline=deadline;
packet.milestones.budget.rates.validUntilEpochSeconds=deadline+3600;(packet.milestones.parentRegistration.rates as any).validUntilEpochSeconds=deadline+3600;
const observedAt=Math.floor(Date.parse(budgetEvidence.observedAt)/1000);
packet.milestones.financialEvidenceRaw=canonical({schemaVersion:'14B.adaptive-financial-evidence.1',observedAt,account:accountBudget,dev:devBudget});
packet.milestones.financial={observedAt,expiresAt:Math.min(accountReview.updatedAt,devReview.updatedAt)+48*3600,
 observedAccountCostMicroUsd:accountReview.actualMicroUsd,parentReservedMicroUsd:832440,maximumAdditionalMicroUsd:167000};
packet.directories={journal:live+'/journal',inputs:live+'/inputs',evidence:live+'/evidence'};
packet.run.phases=boundary.phases;packet.run.externalDependencies=boundary.externalDependencies;packet.run.historicalDependencies=boundary.historicalDependencies;
packet.run.auxiliaryAdoptions=boundary.auxiliaryAdoptions;delete packet.run.inProgressAdoptions;
packet.run.group={...packet.run.group,approvalId,issuedAt:now,expiresAt,initialStackHashes:{
 'AdaptiveRhoPlatform-dev-ExecutionPlane':launchCompletion.templateHash,'AdaptiveRhoPlatform-dev-ControlPlane':launchCompletion.otherStackHash}};
const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,hashFile(path)]));
assert.equal(releaseHash(sourceInventory),expectedSourceInventoryHash,'approved source inventory changed');
packet.run.manifest={...packet.run.manifest,phases:boundary.phases,maximumCloudFormationWrites:12,sourceInventoryHash:expectedSourceInventoryHash};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;validateAdaptiveReleaseExecutionPacket(packet);
const closure=materializeAdaptiveHistoricalClosure({account:packet.account,historicalDependencies:boundary.historicalDependencies,
 externalDependencies:boundary.externalDependencies,inputPhases:launchBindingCapsuleInstallationInputs,readbackPhases:launchBindingCapsuleInstallationReadbacks,
 sourceInputDirectory:absolute(priorLive+'/inputs'),sourceEvidenceDirectory:absolute(priorLive+'/evidence'),
 targetInputDirectory:absolute(packet.directories.inputs),targetEvidenceDirectory:absolute(packet.directories.evidence)});
const packetRaw=canonical(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw)),out=join(root,'artifacts/pre-pilot','adaptive-execution-cutover-session-expiry-window-renewal-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'packet.json'),packetRaw,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-execution-cutover-session-expiry-window-renewal-proposal.1',createdAt:new Date(now*1000).toISOString(),
 approvalId,manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,budgetEvidence:budgetDirectory+'/evidence.json',budgetEvidenceHash:budgetHash,
 deploymentBudgetMaximumAgeSeconds:48*3600,runtimeBudgetExceptionAuthorized:false,closure,
 previousRun:{packetHash:priorHash,launchBindingCompletionHash:releaseHash(launchCompletion),executionCutoverPlanHash:releaseHash(executionPlan),
  executionCutoverPublishAckHash:hashFile(journal+'/execution-cutover--publish-template-ack.json'),changeSetStarted:false},
 serviceDeadline:new Date(deadline*1000).toISOString(),approvalExpiresAt:new Date(expiresAt*1000).toISOString(),supersedesPacket:priorHash,
 expiredCapsule:{payloadHash:capsulePlan.payloadHash,planHash:capsuleReceipt.planHash,reused:false,overwritten:false},
 effects:{phases:boundary.phases,maximumCloudFormationWrites:12,maximumAuxiliaryWrites:1,
  launchBinding:{onlyEnvironmentVariable:'ADAPTIVE_RHO_LAUNCH_REFERENCE',retainedReplacement:'AdaptiveLaunchOperationalVersion'},
  launchCapsule:'at-most-one-new-immutable-publication',scientificLaunchPlan:'exact-no-write-adoption',scientificUpstreamRouting:'exact-no-write-adoption',
  fundingWrites:0,workloadStarts:0,workflowStarts:0,manualLambdaInvocations:0,automaticRetries:false},awsCalls:0,awsWrites:0,requiresExplicitUserApproval:true};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_EXECUTION_CUTOVER_SESSION_EXPIRY_WINDOW_RENEWAL',directory:relative(root,out).replaceAll('\\','/'),
 approvalId,sourceInventoryHash:expectedSourceInventoryHash,sourceInventoryEntries:sources.length,manifestHash,packetHash,
 serviceDeadline:proposal.serviceDeadline,approvalExpiresAt:proposal.approvalExpiresAt,maximumCloudFormationWrites:12,maximumAuxiliaryWrites:1,awsCalls:0,awsWrites:0},null,2));
