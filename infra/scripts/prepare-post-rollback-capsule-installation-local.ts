/** LOCAL ONLY. Builds a four-phase recovery proposal that installs the exact
 * capsule published by the stopped post-rollback continuation. No AWS calls. */
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {
 adaptiveReleaseStaticBoundary,
 validateAdaptiveReleaseExecutionPacket,
 type AdaptiveReleaseExecutionPacket,
} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {materializeAdaptiveHistoricalClosure} from './support/adaptive-release-historical-input-materializer.js';
import {
 buildLaunchBindingCapsuleInstallationBoundary,
 launchBindingCapsuleInstallationInputs,
 launchBindingCapsuleInstallationReadbacks,
} from './support/adaptive-launch-binding-capsule-installation.js';

assert.equal(process.argv.length,2,'no arbitrary arguments');
const root=resolve(__dirname,'../..');
const priorPath='artifacts/pre-pilot/adaptive-post-rollback-execution-continuation-proposal-de64348c-42d8-4a8f-982d-eb566bb17ecf/packet.json';
const capsuleJournal='artifacts/pre-pilot/adaptive-release-live-adaptive-post-rollback-execution-continuation-20261001202952/journal';
const expectedPriorHash='sha256:faeae90720775abc1cfcac03949fabccac3d5856358714e408fb7ac7eaacf767';
const expectedCapsulePayloadHash='sha256:fdb302d1a1e322c609f4123c6250f892161ef47b29d571eecba615e45c9376ac';
const expectedCapsulePlanHash='sha256:afdfafd20de9c773b5a24c8401877624c245a50d6791261bf6faa1a10eec8565';
const absolute=(path:string)=>join(root,path);
const read=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8'));
const hashFile=(path:string)=>contentHash(readFileSync(absolute(path)));
const canonical=(value:unknown)=>JSON.stringify(value);
const now=Math.floor(Date.now()/1000);

const priorBytes=readFileSync(absolute(priorPath));
assert.equal(contentHash(priorBytes),expectedPriorHash,'approved source packet changed');
const prior=JSON.parse(priorBytes.toString('utf8')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);
assert.deepEqual(prior.run.phases,['execution-cutover','parent-cutover','upstream-activation']);
assert(now<prior.milestones.specification.deadline,'published capsule service window expired');

const capsulePlan=read(capsuleJournal+'/auxiliary-launch-capsule--plan.json');
const capsuleReceipt=read(capsuleJournal+'/auxiliary-launch-capsule--complete.json');
const boundary=buildLaunchBindingCapsuleInstallationBoundary({
 historicalDependencies:prior.run.historicalDependencies!,
 existingAuxiliaryAdoptions:prior.run.auxiliaryAdoptions as any,
 capsulePlan,
 capsuleReceipt,
 expectedCapsulePayloadHash,
 expectedCapsulePlanHash,
});

const packet=structuredClone(prior);
const approvalId='ADAPTIVE-POST-ROLLBACK-CAPSULE-INSTALLATION-RECOVERY-'+
 new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14);
const expiresAt=Math.min(capsulePlan.expiresAt,now+10800);
assert(expiresAt>now,'capsule approval evidence expired');
const live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`;
packet.directories={journal:live+'/journal',inputs:live+'/inputs',evidence:live+'/evidence'};
packet.run.phases=boundary.phases;
packet.run.externalDependencies=boundary.externalDependencies;
packet.run.historicalDependencies=boundary.historicalDependencies;
packet.run.auxiliaryAdoptions=boundary.auxiliaryAdoptions;
delete packet.run.inProgressAdoptions;
packet.run.group={...packet.run.group,approvalId,issuedAt:now,expiresAt};

const sources=adaptiveReleaseSourceInventoryPaths(root);
const sourceInventory=Object.fromEntries(sources.map(path=>[path,hashFile(path)]));
packet.run.manifest={
 ...packet.run.manifest,
 phases:boundary.phases,
 maximumCloudFormationWrites:12,
 sourceInventoryHash:releaseHash(sourceInventory),
};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));
const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;
packet.proposalManifestHash=manifestHash;
validateAdaptiveReleaseExecutionPacket(packet);

const closure=materializeAdaptiveHistoricalClosure({
 account:packet.account,
 historicalDependencies:boundary.historicalDependencies,
 externalDependencies:boundary.externalDependencies,
 inputPhases:launchBindingCapsuleInstallationInputs,
 readbackPhases:launchBindingCapsuleInstallationReadbacks,
 sourceInputDirectory:absolute(prior.directories.inputs),
 sourceEvidenceDirectory:absolute(prior.directories.evidence),
 targetInputDirectory:absolute(packet.directories.inputs),
 targetEvidenceDirectory:absolute(packet.directories.evidence),
});

const packetBytes=canonical(packet)+'\n';
const packetHash=contentHash(Buffer.from(packetBytes));
const out=join(root,'artifacts/pre-pilot','adaptive-post-rollback-capsule-installation-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});
writeFileSync(join(out,'packet.json'),packetBytes,{flag:'wx'});
const proposal={
 schemaVersion:'14B.adaptive-post-rollback-capsule-installation-proposal.1',
 createdAt:new Date(now*1000).toISOString(),approvalId,
 manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,closure,
 serviceDeadline:new Date(packet.milestones.specification.deadline*1000).toISOString(),
 approvalExpiresAt:new Date(expiresAt*1000).toISOString(),
 supersedesPacket:expectedPriorHash,
 adoptedCapsule:{payloadHash:capsulePlan.payloadHash,planHash:capsuleReceipt.planHash,identityHash:capsulePlan.identityHash},
 effects:{
  phases:boundary.phases,
  externalDependencies:Object.keys(boundary.externalDependencies),
  maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,
  launchBinding:{onlyEnvironmentVariable:'ADAPTIVE_RHO_LAUNCH_REFERENCE',retainedReplacement:'AdaptiveLaunchOperationalVersion'},
  launchCapsule:'exact-no-write-adoption',scientificLaunchPlan:'exact-no-write-adoption',
  scientificUpstreamRouting:'exact-no-write-adoption',fundingWrites:0,workloadStarts:0,
  workflowStarts:0,manualLambdaInvocations:0,automaticRetries:false,
 },
 awsCalls:0,awsWrites:0,requiresExplicitUserApproval:true,
};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({
 status:'PASS_LOCAL_POST_ROLLBACK_CAPSULE_INSTALLATION_PROPOSAL',
 directory:relative(root,out).replaceAll('\\','/'),approvalId,
 sourceInventoryHash:packet.run.manifest.sourceInventoryHash,
 sourceInventoryEntries:sources.length,manifestHash,packetHash,
 serviceDeadline:proposal.serviceDeadline,approvalExpiresAt:proposal.approvalExpiresAt,
 adoptedCapsule:proposal.adoptedCapsule,maximumCloudFormationWrites:12,
 maximumAuxiliaryWrites:0,awsCalls:0,awsWrites:0,
},null,2));
