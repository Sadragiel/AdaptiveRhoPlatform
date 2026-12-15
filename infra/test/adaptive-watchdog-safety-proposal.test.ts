import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectAdaptiveWatchdogSafetyProposal,type AdaptiveWatchdogSafetyProposal} from '../lib/adaptive-watchdog-safety-proposal.js';
const h=(c:string)=>'sha256:'+c.repeat(64),now=2_000_000_000;
function proposal():AdaptiveWatchdogSafetyProposal{return{schemaVersion:'14B.adaptive-watchdog-safety-proposal.1',approvalId:'ADAPTIVE-WATCHDOG-SAFETY-REPAIR-20330518033320',issuedAt:now,expiresAt:now+86400,
 sourceInventoryHash:h('1'),preflightEvidenceHash:h('2'),baselineTemplateHash:h('3'),packageHash:h('4'),imageManifestHash:h('5'),oldImageDigest:h('6'),newImageDigest:h('5'),
 runtimeVersionLogicalId:'AdaptiveWatchdogRuntimeVersion238cc78dd97d6cdf',scheduleVersion:'2',runtimeBindingAbsent:true,eventInvokeConfigAbsent:true,
 limits:{maximumEcrPublications:1,maximumCloudFormationWrites:3,maximumOperatorMutations:0,maximumWorkflowStarts:0,automaticRetries:false},
 prohibitions:{funding:true,fargate:true,workflow:true,manualLambda:true,routingMutation:true,iamChanges:true,deletions:true},stoppedCombinedPacketHash:h('7'),
 stoppedCombinedRun:'artifacts/pre-pilot/adaptive-release-live-adaptive-technical-e2e-20261007142847'};}
test('watchdog safety proposal is narrowly bounded and non-executable before approval',()=>{const checked=inspectAdaptiveWatchdogSafetyProposal(proposal(),now);assert.match(checked.proposalHash,/^sha256:/);assert.equal(checked.executeAuthorized,false);});
test('watchdog safety proposal rejects widened effects and identity drift',()=>{for(const mutate of [(p:any)=>p.limits.maximumOperatorMutations=1,(p:any)=>p.prohibitions.workflow=false,(p:any)=>p.newImageDigest=h('8'),(p:any)=>p.runtimeBindingAbsent=false]){const p=proposal();mutate(p);assert.throws(()=>inspectAdaptiveWatchdogSafetyProposal(p,now));}});
