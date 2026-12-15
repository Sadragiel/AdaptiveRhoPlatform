/** Pure immutable authority envelope for the watchdog runtime safety repair.
 * It deliberately grants no operator, funding, workflow, Fargate or manual
 * Lambda authority. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

const hashPattern=/^sha256:[a-f0-9]{64}$/;
export type AdaptiveWatchdogSafetyProposal={
 schemaVersion:'14B.adaptive-watchdog-safety-proposal.1';approvalId:string;
 issuedAt:number;expiresAt:number;sourceInventoryHash:string;preflightEvidenceHash:string;
 baselineTemplateHash:string;packageHash:string;imageManifestHash:string;
 oldImageDigest:string;newImageDigest:string;runtimeVersionLogicalId:string;
 scheduleVersion:string;runtimeBindingAbsent:true;eventInvokeConfigAbsent:true;
 limits:{maximumEcrPublications:1;maximumCloudFormationWrites:3;maximumOperatorMutations:0;maximumWorkflowStarts:0;automaticRetries:false};
 prohibitions:{funding:true;fargate:true;workflow:true;manualLambda:true;routingMutation:true;iamChanges:true;deletions:true};
 stoppedCombinedPacketHash:string;stoppedCombinedRun:string;
};
function digest(value:string){assert.match(value,hashPattern);return value;}
export function inspectAdaptiveWatchdogSafetyProposal(p:AdaptiveWatchdogSafetyProposal,now=Math.floor(Date.now()/1000)){
 assert.equal(p.schemaVersion,'14B.adaptive-watchdog-safety-proposal.1');
 assert.match(p.approvalId,/^ADAPTIVE-WATCHDOG-SAFETY-REPAIR-[0-9]{14}$/);
 assert(Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.expiresAt>p.issuedAt&&p.expiresAt>now);
 for(const value of [p.sourceInventoryHash,p.preflightEvidenceHash,p.baselineTemplateHash,p.packageHash,p.imageManifestHash,
  p.oldImageDigest,p.newImageDigest,p.stoppedCombinedPacketHash])digest(value);
 assert.notEqual(p.oldImageDigest,p.newImageDigest);assert.equal(p.newImageDigest,p.imageManifestHash);
 assert.match(p.runtimeVersionLogicalId,/^AdaptiveWatchdogRuntimeVersion[a-f0-9]{16}$/);assert.match(p.scheduleVersion,/^[1-9][0-9]{0,8}$/);
 assert.equal(p.runtimeBindingAbsent,true);assert.equal(p.eventInvokeConfigAbsent,true);
 assert.deepEqual(p.limits,{maximumEcrPublications:1,maximumCloudFormationWrites:3,maximumOperatorMutations:0,maximumWorkflowStarts:0,automaticRetries:false});
 assert.deepEqual(p.prohibitions,{funding:true,fargate:true,workflow:true,manualLambda:true,routingMutation:true,iamChanges:true,deletions:true});
 assert.match(p.stoppedCombinedRun,/^artifacts\/pre-pilot\/adaptive-release-live-adaptive-technical-e2e-[0-9]{14}$/);
 return {proposalHash:contentHash(Buffer.from(JSON.stringify(p)+'\n')),executeAuthorized:false,operatorAuthorized:false};
}
