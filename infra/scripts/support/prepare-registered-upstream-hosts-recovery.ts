/** LOCAL ONLY. Replaces a rolled-back registered-upstream-hosts transaction
 * without editing or reusing its consumed CloudFormation change set. */
import assert from 'node:assert/strict';
import {constants,copyFileSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases,releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseApprovalManifest} from '../../lib/adaptive-release-approval.js';
import {inspectScientificBudgetEvidenceV2} from '../../lib/scientific-budget-evidence-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './adaptive-release-source-inventory.js';
import {AdaptiveReleaseEvidenceJournal} from './adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';

assert.equal(process.argv.length,5,'usage: <companion-recovery-proposal-directory> <permission-evidence.json> <budget-readiness-directory>');
const [priorArg,permissionArg,budgetArg]=process.argv.slice(2);
assert.match(priorArg,/^adaptive-release-companion-recovery-proposal-[a-f0-9-]{36}$/);
assert.match(permissionArg,/^adaptive-release-permissions-[a-f0-9-]{36}\/evidence\.json$/);
assert.match(budgetArg,/^budget-readiness-[a-f0-9-]{36}$/);
const root=resolve(__dirname,'../../..'),read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),
 priorDirectory=join(root,'artifacts/pre-pilot',priorArg),prior=read(join(priorDirectory,'packet.json')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);
assert.equal(prior.run.group.approvalId,'ADAPTIVE-COMPANION-STATIC-VERSION-RECOVERY-20260925074925');

const oldLive=join(root,prior.directories.journal,'..'),companionPlan=read(join(oldLive,'journal/companion--plan.json')),
 companion=read(join(oldLive,'journal/companion--complete.json'));
assert.equal(releaseHash(companionPlan),companion.planHash);assert.equal(companionPlan.templateHash,companion.templateHash);
assert.equal(companionPlan.otherStackHash,companion.otherStackHash);assert.equal(companion.stackStatus,'UPDATE_COMPLETE');
assert.equal(companion.activeResourcesAbsent,true);
const disabled=(prior.run.externalDependencies as any)['disabled-hosts'];assert.equal(disabled?.phase,'disabled-hosts');
const companionExternal={schemaVersion:'14B.external-release-dependency.1' as const,phase:'companion' as const,
 installedTemplateHash:companion.templateHash,
 readbackHash:releaseHash({qualifiedReadbackHash:companion.qualifiedReadbackHash,retainedResourceReadbackHash:companion.retainedResourceReadbackHash}),
 approvalEvidenceHash:companion.planHash};
const historicalDependencies={...structuredClone(prior.run.historicalDependencies),
 companion:{schemaVersion:'14B.historical-release-dependency.1' as const,phase:'companion' as const,plan:companionPlan,completion:companion,
  adoptedDependencies:{finalizer:structuredClone((prior.run.externalDependencies as any).finalizer)}}};
assert.deepEqual(Object.keys(historicalDependencies).sort(),['companion','finalizer','validator']);
assert.equal(companionPlan.dependencyReceipts.finalizer,releaseHash((prior.run.externalDependencies as any).finalizer));
const phases:ReleasePhase[]=adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf('registered-upstream-hosts'));
assert.equal(phases.length,8);assert.equal(phases[0],'registered-upstream-hosts');assert.equal(phases.at(-1),'upstream-activation');

const permission=read(join(root,'artifacts/step14b',permissionArg));
assert.equal(permission.schemaVersion,'14B.adaptive-release-permission-evidence.1');assert.equal(permission.region,'us-east-1');
assert.equal(permission.readOnly,true);assert.match(permission.permissionReadbackHash,/^sha256:[a-f0-9]{64}$/);
const now=Math.floor(Date.now()/1000),deadline=now+10800,expiresAt=now+14400,
 approvalId='ADAPTIVE-REGISTERED-UPSTREAM-HOSTS-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 liveDirectory=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,packet=structuredClone(prior) as AdaptiveReleaseExecutionPacket;
const budgetDirectory=join(root,'artifacts/step14b',budgetArg),budgetComplete=read(join(budgetDirectory,'complete.json')),
 accountBudget=read(join(budgetDirectory,'AdaptiveRhoPlatform-Monthly-20USD.json')),
 devBudget=read(join(budgetDirectory,'adaptive-rho-dev-monthly-5usd.json')),
 observedAt=Math.floor(Date.parse(budgetComplete.observedAt)/1000),
 accountReview=inspectScientificBudgetEvidenceV2(accountBudget,'account',now,43200),devReview=inspectScientificBudgetEvidenceV2(devBudget,'dev',now,43200);
assert.equal(budgetComplete.readOnly,true);assert.equal(budgetComplete.launchAuthorized,false);assert(now-observedAt<43200,'budget evidence expired');
assert(accountReview.actualMicroUsd<accountReview.limitMicroUsd);assert(devReview.actualMicroUsd+832440+167000<=devReview.limitMicroUsd);
assert(deadline<observedAt+43200,'budget evidence cannot cover recovery deadline');
packet.directories={journal:liveDirectory+'/journal',inputs:liveDirectory+'/inputs',evidence:liveDirectory+'/evidence'};
packet.pins.binding.controller.deadline=deadline;packet.milestones.parentRegistration.deadline=deadline;
packet.milestones.specification.deadline=deadline;packet.milestones.budget.deadline=deadline;packet.milestones.budget.windowStart=now;
(packet.milestones.parentRegistration.rates as any).validUntilEpochSeconds=expiresAt+3600;packet.milestones.budget.rates.validUntilEpochSeconds=expiresAt+3600;
packet.milestones.financialEvidenceRaw=JSON.stringify({schemaVersion:'14B.adaptive-financial-evidence.1',observedAt,account:accountBudget,dev:devBudget});
packet.milestones.financial={observedAt,expiresAt:observedAt+43200,observedAccountCostMicroUsd:accountReview.actualMicroUsd,
 parentReservedMicroUsd:832440,maximumAdditionalMicroUsd:167000};

const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,contentHash(readFileSync(join(root,path)))]));
const manifest:AdaptiveReleaseApprovalManifest={...structuredClone(prior.run.manifest),phases,
 sourceInventoryHash:releaseHash(sourceInventory),staticInputHash:'sha256:'+'0'.repeat(64),permissionReadbackHash:permission.permissionReadbackHash,
 maximumCloudFormationWrites:phases.length*3};
const group={schemaVersion:'14B.adaptive-release-group.1' as const,approvalId,issuedAt:now,expiresAt,
 approvedInventoryHash:'sha256:'+'0'.repeat(64),initialStackHashes:{
  'AdaptiveRhoPlatform-dev-ExecutionPlane':companion.templateHash,
  'AdaptiveRhoPlatform-dev-ControlPlane':companion.otherStackHash}};
packet.run={...packet.run,phases,externalDependencies:{'disabled-hosts':disabled,companion:companionExternal},historicalDependencies,manifest,group};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;validateAdaptiveReleaseExecutionPacket(packet);

const out=join(root,'artifacts/pre-pilot','adaptive-release-registered-hosts-recovery-proposal-'+randomUUID());mkdirSync(out,{recursive:true});
const newLive=join(root,liveDirectory),newInputs=join(newLive,'inputs'),newEvidence=join(newLive,'evidence');mkdirSync(newInputs,{recursive:true});mkdirSync(newEvidence,{recursive:true});
for(const [phase,value] of Object.entries(historicalDependencies) as any){
 const inputName=`${phase}-${value.plan.inputHash.slice(7)}.json`;copyFileSync(join(oldLive,'inputs',inputName),join(newInputs,inputName),constants.COPYFILE_EXCL);
 const names=readdirSync(join(oldLive,'evidence')).filter(name=>name.startsWith(`${phase}-readback-`)&&name.endsWith('.json'));
 assert(names.length>0,`missing historical readback for ${phase}`);for(const name of names)copyFileSync(join(oldLive,'evidence',name),join(newEvidence,name),constants.COPYFILE_EXCL);
}
const copiedInputs=new AdaptiveReleaseInputStore(newInputs),copiedEvidence=new AdaptiveReleaseEvidenceJournal(newEvidence);
for(const [phase,value] of Object.entries(historicalDependencies) as any){copiedInputs.load(phase,value.plan.inputHash,prior.account);copiedEvidence.loadPhaseReadback(phase,value.completion,prior.account);}
const canonical=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(canonical));writeFileSync(join(out,'packet.json'),canonical,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-release-registered-hosts-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,
 manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,priorApprovalId:prior.run.group.approvalId,
 priorChangeSet:'step14b-registered-upstream-hosts-13c6218511ae319cffa57af1278c0097',priorChangeSetExecutedAndRolledBack:true,
 externalDependencies:packet.run.externalDependencies,historicalDependencies:packet.run.historicalDependencies,
 deadline:new Date(deadline*1000).toISOString(),approvalExpiresAt:new Date(expiresAt*1000).toISOString(),permissionEvidence:`artifacts/step14b/${permissionArg}`,
 budgetEvidence:`artifacts/step14b/${budgetArg}`,effects:{cloudFormationPhases:phases.length,maximumCloudFormationWrites:phases.length*3,
  auxiliaryWrites:3,maximumAwsWrites:phases.length*3+3,scheduledWatchdogInvocations:true,fundingWrites:0,workloadStarts:0,
  manualLambdaInvocations:0,automaticRetries:false,deletions:0},requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_REGISTERED_UPSTREAM_HOSTS_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,
 manifestHash,packetHash,sourceInventoryHash:packet.run.manifest.sourceInventoryHash,permissionReadbackHash:permission.permissionReadbackHash,
 deadline:proposal.deadline,approvalExpiresAt:proposal.approvalExpiresAt,maximumAwsWrites:proposal.effects.maximumAwsWrites,awsCalls:0,awsWrites:0},null,2));
