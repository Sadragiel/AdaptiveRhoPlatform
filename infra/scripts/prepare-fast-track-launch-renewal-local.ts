/** LOCAL ONLY. Creates a fresh four-phase renewal proposal that adopts the
 * already-published fast-track capsule. No AWS call or write. */
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {materializeAdaptiveHistoricalClosure} from './support/adaptive-release-historical-input-materializer.js';
import {buildLaunchBindingCapsuleInstallationBoundary,launchBindingCapsuleInstallationInputs,launchBindingCapsuleInstallationReadbacks} from './support/adaptive-launch-binding-capsule-installation.js';

const root=resolve(__dirname,'../..'),priorArg='artifacts/pre-pilot/adaptive-fast-track-cutover-proposal-c5d39a63-5989-465d-b236-5562850aedb8/packet.json',
 sourceArg='artifacts/pre-pilot/adaptive-release-execution-cutover-continuation-proposal-cdebcd30-e848-407c-863f-fc86cff57f67/packet.json',
 capsuleJournal='artifacts/pre-pilot/adaptive-release-live-adaptive-fast-track-cutover-20260930111059/journal',absolute=(path:string)=>join(root,path),
 read=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8')),hashFile=(path:string)=>contentHash(readFileSync(absolute(path))),now=Math.floor(Date.now()/1000);
assert.equal(process.argv.length,2,'no arbitrary arguments');const priorBytes=readFileSync(absolute(priorArg)),sourceBytes=readFileSync(absolute(sourceArg));
assert.equal(contentHash(priorBytes),'sha256:c2d21cdc94e75b64bd0da4445554c80a07ee49b2bb4711d9f6dafd8c76d6a5f3');
assert.equal(contentHash(sourceBytes),'sha256:e2db2863f2086e046a3eca59d98c157ee4faece0bce80f308a7a6f6175ca95bd');
const prior=JSON.parse(priorBytes.toString('utf8')) as AdaptiveReleaseExecutionPacket,source=JSON.parse(sourceBytes.toString('utf8')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);validateAdaptiveReleaseExecutionPacket(source);assert(now<prior.milestones.specification.deadline,'capsule service window expired');
const capsulePlan=read(capsuleJournal+'/auxiliary-launch-capsule--plan.json'),capsuleReceipt=read(capsuleJournal+'/auxiliary-launch-capsule--complete.json'),
 boundary=buildLaunchBindingCapsuleInstallationBoundary({historicalDependencies:source.run.historicalDependencies!,
  existingAuxiliaryAdoptions:prior.run.auxiliaryAdoptions as any,capsulePlan,capsuleReceipt,
  expectedCapsulePayloadHash:'sha256:4584e2e275a0d1e32e9ba61b500adea2cfcc5e55cbf1198c752f7b35529a455f',
  expectedCapsulePlanHash:'sha256:bb118e3013c01126d553c8771a355b219efbdfe2ab0592b26b6f56157ba06ec5'}),packet=structuredClone(prior),
 approvalId='ADAPTIVE-LAUNCH-BINDING-RENEWAL-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 expiresAt=Math.min(capsulePlan.expiresAt,now+10800),live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`;
assert(expiresAt>now);packet.directories={journal:live+'/journal',inputs:live+'/inputs',evidence:live+'/evidence'};
packet.run.phases=boundary.phases;packet.run.externalDependencies=boundary.externalDependencies;packet.run.historicalDependencies=boundary.historicalDependencies;
packet.run.auxiliaryAdoptions=boundary.auxiliaryAdoptions;delete packet.run.inProgressAdoptions;
packet.run.group={...packet.run.group,approvalId,issuedAt:now,expiresAt};
const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,hashFile(path)]));
packet.run.manifest={...packet.run.manifest,phases:boundary.phases,maximumCloudFormationWrites:12,sourceInventoryHash:releaseHash(sourceInventory)};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;validateAdaptiveReleaseExecutionPacket(packet);
const closure=materializeAdaptiveHistoricalClosure({account:packet.account,historicalDependencies:boundary.historicalDependencies,
 externalDependencies:boundary.externalDependencies,inputPhases:launchBindingCapsuleInstallationInputs,readbackPhases:launchBindingCapsuleInstallationReadbacks,
 sourceInputDirectory:absolute(source.directories.inputs),sourceEvidenceDirectory:absolute(source.directories.evidence),
 targetInputDirectory:absolute(packet.directories.inputs),targetEvidenceDirectory:absolute(packet.directories.evidence)});
const packetRaw=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw)),out=join(root,'artifacts/pre-pilot','adaptive-fast-track-launch-renewal-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'packet.json'),packetRaw,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-fast-track-launch-renewal-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,
 manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,closure,serviceDeadline:new Date(packet.milestones.specification.deadline*1000).toISOString(),
 approvalExpiresAt:new Date(expiresAt*1000).toISOString(),supersedesPacket:'sha256:c2d21cdc94e75b64bd0da4445554c80a07ee49b2bb4711d9f6dafd8c76d6a5f3',
 adoptedCapsule:{payloadHash:capsulePlan.payloadHash,planHash:capsuleReceipt.planHash,identityHash:capsulePlan.identityHash},
 effects:{phases:boundary.phases,externalDependencies:Object.keys(boundary.externalDependencies),maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,
  launchCapsule:'exact-no-write-adoption',scientificLaunchPlan:'exact-no-write-adoption',scientificUpstreamRouting:'exact-no-write-adoption',
  fundingWrites:0,workloadStarts:0,workflowStarts:0,manualLambdaInvocations:0,automaticRetries:false},awsCalls:0,awsWrites:0,requiresExplicitUserApproval:true};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_FAST_TRACK_LAUNCH_RENEWAL_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,
 sourceInventoryHash:packet.run.manifest.sourceInventoryHash,sourceInventoryEntries:sources.length,manifestHash,packetHash,serviceDeadline:proposal.serviceDeadline,
 approvalExpiresAt:proposal.approvalExpiresAt,maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,awsCalls:0,awsWrites:0},null,2));
