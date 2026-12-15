import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {runAdaptiveReleaseProduction} from '../scripts/support/adaptive-release-production-runner.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';

test('production runner fails closed before AWS when approval manifest and group differ',async()=>{
 const root=mkdtempSync(join(tmpdir(),'adaptive-production-runner-')),now=1000,h=(s:string)=>releaseHash(s),account='000000000000',
 manifest:any={schemaVersion:'14B.adaptive-release-approval-manifest.1',region:'us-east-1',stacks:['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'],phases:['worker-image'],sourceInventoryHash:h('s'),staticInputHash:h('i'),permissionReadbackHash:h('p'),maximumCloudFormationWrites:3,scheduledWatchdogInvocations:true,immutablePublications:['scientific-launch-plan','launch-capsule'],conditionalRegistrations:['scientific-upstream-routing'],maximumTechnicalReservationMicroUsd:167000,automaticRetries:false,fundingAuthorized:false,workloadLaunchAuthorized:false},
 approval:any={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:'LOCAL-RUNNER-NOT-AUTHORITY',manifestHash:releaseHash(manifest),issuedAt:900,expiresAt:1100,deploymentAuthorized:true},
 group:any={schemaVersion:'14B.adaptive-release-group.1',approvalId:approval.approvalId,issuedAt:900,expiresAt:1100,approvedInventoryHash:h('wrong'),initialStackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':h('e'),'AdaptiveRhoPlatform-dev-ControlPlane':h('c')}},calls:string[]=[],
 input:any={account,mode:'reconcile',group,manifest,approval,readiness:{},pins:{},journalDirectory:join(root,'journal'),inputDirectory:join(root,'inputs'),evidenceDirectory:join(root,'evidence'),maximumPolls:0,intervalMilliseconds:1000},
 dependencies:any={call:async(op:string)=>{calls.push(op);throw Error('AWS must not be called')},now:()=>now,wait:async()=>{},plan:async()=>{throw Error('plan')},launch:async()=>{throw Error('launch')},routing:async()=>{throw Error('routing')},progress:async()=>{}};
 await assert.rejects(()=>runAdaptiveReleaseProduction(input,dependencies));assert.deepEqual(calls,[]);
});
