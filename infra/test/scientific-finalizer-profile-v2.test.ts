import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFinalizerProfileV2,checkFinalizerWorkerWindowV2, type FinalizerProfileV2} from '../lib/scientific-finalizer-profile-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
const p:FinalizerProfileV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
 workerWindowSeconds:600,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15};
test('validator nested within finalizer fits single stage deadline',()=>{
 assert.equal(checkFinalizerProfileV2(p,60,30).stageSeconds,780);
});
test('combined timeout and insufficient commit margin fail closed',()=>{
 assert.throws(()=>checkFinalizerProfileV2({...p,workerWindowSeconds:800},60,30),/900/);
 assert.throws(()=>checkFinalizerProfileV2(p,100,30),/fit/);
});

test('worker timing includes longest stage, watchdog allowance and stop grace',()=>{
 const envelope:any={stopGraceSeconds:30,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:360}]))};
 assert.equal(checkFinalizerWorkerWindowV2(p,envelope),450);
 envelope.stages.training.taskDeadlineSeconds=600;
 assert.throws(()=>checkFinalizerWorkerWindowV2(p,envelope),/understates/);
 assert.equal(checkFinalizerWorkerWindowV2({...p,workerWindowSeconds:690},envelope),690);
 assert.equal(checkFinalizerProfileV2({...p,workerWindowSeconds:690},60,30).stageSeconds,870);
});
