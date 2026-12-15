import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
const hp=/^sha256:[a-f0-9]{64}$/;
export type AdaptiveWatchdogCommandIdentityProposal={schemaVersion:'14B.adaptive-watchdog-command-identity-recovery-proposal.1';approvalId:string;issuedAt:number;expiresAt:number;
 sourceInventoryHash:string;preflightEvidenceHash:string;diagnosticCompletionEvidenceHash:string;baselineTemplateHash:string;proposedTemplateHash:string;packageHash:string;verificationHash:string;localImageDigest:string;oldImageDigest:string;imageTag:string;versionId:string;
 runtimeBindingAbsent:true;limits:{maximumEcrPublications:1;maximumCloudFormationWrites:3;maximumOperatorMutations:0;maximumWorkflowStarts:0;automaticRetries:false};prohibitions:{funding:true;fargate:true;workflow:true;manualLambda:true;routingMutation:true;iamChanges:true;deletions:true};};
export function inspectAdaptiveWatchdogCommandIdentityProposal(p:AdaptiveWatchdogCommandIdentityProposal,now=Math.floor(Date.now()/1000)){
 assert.equal(p.schemaVersion,'14B.adaptive-watchdog-command-identity-recovery-proposal.1');assert.match(p.approvalId,/^ADAPTIVE-WATCHDOG-BUNDLED-SDK-COMMAND-IDENTITY-RECOVERY-[0-9]{14}$/);assert(Number.isSafeInteger(p.issuedAt)&&p.expiresAt>p.issuedAt&&p.expiresAt>now);
 for(const value of [p.sourceInventoryHash,p.preflightEvidenceHash,p.diagnosticCompletionEvidenceHash,p.baselineTemplateHash,p.proposedTemplateHash,p.packageHash,p.verificationHash,p.localImageDigest,p.oldImageDigest])assert.match(value,hp);
 assert.notEqual(p.oldImageDigest,p.localImageDigest);assert.match(p.imageTag,/^step14b-adaptive-host-command-identity-[a-f0-9]{16}$/);assert.match(p.versionId,/^AdaptiveWatchdogRuntimeVersion[a-f0-9]{16}$/);assert.equal(p.runtimeBindingAbsent,true);
 assert.deepEqual(p.limits,{maximumEcrPublications:1,maximumCloudFormationWrites:3,maximumOperatorMutations:0,maximumWorkflowStarts:0,automaticRetries:false});assert.deepEqual(p.prohibitions,{funding:true,fargate:true,workflow:true,manualLambda:true,routingMutation:true,iamChanges:true,deletions:true});
 return{packetHash:contentHash(Buffer.from(JSON.stringify(p)+'\n')),executeAuthorized:false,operatorAuthorized:false};
}
