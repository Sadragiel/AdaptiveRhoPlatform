/** Short-lived authority evidence for activation phases. This is not a budget
 * reader: a separate read-only preflight must create the record from verified
 * permissions, finances and idle-state evidence. Binding copies hashes only
 * after exact group/approval/time checks. */
import assert from 'node:assert/strict';import {releaseHash} from './adaptive-release-transaction.js';import type {AdaptiveReleaseApprovalRecord} from './adaptive-release-approval.js';
export interface AdaptiveReleaseReadinessRecord {schemaVersion:'14B.adaptive-release-readiness.1';region:'us-east-1';observedAt:number;expiresAt:number;
 groupHash:string;permissionReadbackHash:string;financialEvidenceHash:string;quiescenceEvidenceHash:string;adaptiveReadbackHash:string;approvalEvidenceHash:string;
 tasksIdle:true;workflowsIdle:true;scheduledWatchdogAccepted:true;fundingAuthorized:false;workloadLaunchAuthorized:false;}
const digest=(v:unknown)=>{assert.equal(typeof v,'string');assert.match(v as string,/^sha256:[a-f0-9]{64}$/);};
export function bindAdaptiveReleaseReadiness(raw:AdaptiveReleaseReadinessRecord,groupHash:string,approval:AdaptiveReleaseApprovalRecord,now:()=>number){
 const r=structuredClone(raw);assert.deepEqual(Object.keys(r).sort(),['schemaVersion','region','observedAt','expiresAt','groupHash','permissionReadbackHash','financialEvidenceHash','quiescenceEvidenceHash','adaptiveReadbackHash','approvalEvidenceHash','tasksIdle','workflowsIdle','scheduledWatchdogAccepted','fundingAuthorized','workloadLaunchAuthorized'].sort());
 assert.equal(r.schemaVersion,'14B.adaptive-release-readiness.1');assert.equal(r.region,'us-east-1');for(const v of [r.groupHash,r.permissionReadbackHash,r.financialEvidenceHash,r.quiescenceEvidenceHash,r.adaptiveReadbackHash,r.approvalEvidenceHash])digest(v);
 assert.equal(r.groupHash,groupHash);assert.equal(r.approvalEvidenceHash,releaseHash(approval));assert.equal(r.tasksIdle,true);assert.equal(r.workflowsIdle,true);assert.equal(r.scheduledWatchdogAccepted,true);assert.equal(r.fundingAuthorized,false);assert.equal(r.workloadLaunchAuthorized,false);
 assert(Number.isSafeInteger(r.observedAt)&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>r.observedAt&&r.expiresAt-r.observedAt<=300);
 const current=now();assert(Number.isSafeInteger(current)&&current>=r.observedAt&&current<r.expiresAt&&current-r.observedAt<=300,'stale adaptive release readiness');
 return {execution:async(input:{account:string},stage:'before'|'after')=>{assert(['before','after'].includes(stage));return{at:now(),inputHash:releaseHash(input),financialEvidenceHash:r.financialEvidenceHash,quiescenceEvidenceHash:r.quiescenceEvidenceHash,approvalEvidenceHash:r.approvalEvidenceHash};},
  final:async(input:{account:string},stage:'before'|'after')=>{assert(['before','after'].includes(stage));return{at:now(),inputHash:releaseHash(input),adaptiveReadbackHash:r.adaptiveReadbackHash,financialEvidenceHash:r.financialEvidenceHash,quiescenceEvidenceHash:r.quiescenceEvidenceHash,approvalEvidenceHash:r.approvalEvidenceHash};}};
}
