/** LOCAL ONLY. Creates a four-phase continuation that installs an exact,
 * already-published launch capsule through launch-binding. No AWS calls. */
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {materializeAdaptiveHistoricalClosure} from './support/adaptive-release-historical-input-materializer.js';
import {buildLaunchBindingCapsuleInstallationBoundary,launchBindingCapsuleInstallationInputs,launchBindingCapsuleInstallationReadbacks} from './support/adaptive-launch-binding-capsule-installation.js';

assert.equal(process.argv.length,5,'usage: <prior packet> <historical source packet> <capsule journal>');
const [priorArg,sourceArg,journalArg]=process.argv.slice(2),root=resolve(__dirname,'../..');
for(const value of [priorArg,sourceArg,journalArg])assert(!value.includes('..')&&!value.includes('\\')&&!value.startsWith('/'));
const absolute=(path:string)=>join(root,path),canonical=(value:unknown)=>JSON.stringify(value),read=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8')),
 hashFile=(path:string)=>contentHash(readFileSync(absolute(path))),now=Math.floor(Date.now()/1000);
const priorBytes=readFileSync(absolute(priorArg)),sourceBytes=readFileSync(absolute(sourceArg));
assert.equal(contentHash(priorBytes),'sha256:3478dba706c1aeae95edf0bea813c6020bc6e1fbfc44dd0185f2032309f90d70','superseded packet changed');
assert.equal(contentHash(sourceBytes),'sha256:5c9c6fcc00507cce35d0985dbdb2b9dd4667ff32cc198cba746ef2d94428f9c3','historical source packet changed');
const prior=JSON.parse(priorBytes.toString('utf8')) as AdaptiveReleaseExecutionPacket,source=JSON.parse(sourceBytes.toString('utf8')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);validateAdaptiveReleaseExecutionPacket(source);
assert(now<prior.milestones.specification.deadline,'published launch capsule service window expired');
const capsulePlan=read(journalArg+'/auxiliary-launch-capsule--plan.json'),capsuleReceipt=read(journalArg+'/auxiliary-launch-capsule--complete.json');
const boundary=buildLaunchBindingCapsuleInstallationBoundary({historicalDependencies:source.run.historicalDependencies!,
 existingAuxiliaryAdoptions:prior.run.auxiliaryAdoptions as any,capsulePlan,capsuleReceipt,
 expectedCapsulePayloadHash:'sha256:1b7441649d4be393f32a908555bf451fdfc8c2171aa3a3758b7b7485c4b485ee',
 expectedCapsulePlanHash:'sha256:fd8f16ccf17c6be29fad4933c3d2f98b34ee5cac27606212d437464ec518d53b'});
const packet=structuredClone(prior),approvalId='ADAPTIVE-LAUNCH-BINDING-CAPSULE-INSTALLATION-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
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
const packetBytes=canonical(packet)+'\n',packetHash=contentHash(Buffer.from(packetBytes)),out=join(root,'artifacts/pre-pilot','adaptive-release-launch-binding-capsule-installation-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'packet.json'),packetBytes,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-launch-binding-capsule-installation-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,
 manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,closure,serviceDeadline:new Date(packet.milestones.specification.deadline*1000).toISOString(),
 approvalExpiresAt:new Date(expiresAt*1000).toISOString(),supersedesPacket:'sha256:3478dba706c1aeae95edf0bea813c6020bc6e1fbfc44dd0185f2032309f90d70',
 adoptedCapsule:{payloadHash:capsulePlan.payloadHash,planHash:capsuleReceipt.planHash,identityHash:capsulePlan.identityHash},
 effects:{phases:boundary.phases,externalDependencies:Object.keys(boundary.externalDependencies),maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,
  launchCapsule:'exact-no-write-adoption',scientificLaunchPlan:'exact-no-write-adoption',scientificUpstreamRouting:'exact-no-write-adoption',
  scheduledWatchdogInvocations:true,fundingWrites:0,workloadStarts:0,manualLambdaInvocations:0,automaticRetries:false},awsCalls:0,awsWrites:0,requiresExplicitUserApproval:true};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_CAPSULE_INSTALLATION_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,
 sourceInventoryHash:packet.run.manifest.sourceInventoryHash,sourceInventoryEntries:sources.length,manifestHash,packetHash,
 serviceDeadline:proposal.serviceDeadline,approvalExpiresAt:proposal.approvalExpiresAt,maximumAwsWrites:12,awsCalls:0,awsWrites:0},null,2));
