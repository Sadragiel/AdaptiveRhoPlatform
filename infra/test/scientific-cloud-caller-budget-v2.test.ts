import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateCloudCallerBudgetV2,type CloudCallerProfileV2} from '../lib/scientific-cloud-caller-budget-v2.js';
import type {ValidatorBudgetV2} from '../lib/scientific-validator-budget-v2.js';
const arn=(name:string)=>`arn:aws:lambda:us-east-1:000000000000:function:${name}:1`;
const p:ValidatorBudgetV2={functionArn:arn('validator'),codeHash:'sha256:'+'a'.repeat(64),scopeHash:'sha256:'+'b'.repeat(64),
 memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:'synthetic-only',rateValidUntil:1000,
 microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
 finalizer:{functionArn:arn('finalizer'),memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
 workerWindowSeconds:690,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}};
const c:CloudCallerProfileV2={functionArn:arn('caller'),memoryMiB:256,timeoutSeconds:180,billedInitAllowanceSeconds:30,
 maxInvocations:12,dispatchAndResponseMarginSeconds:30};
test('nested caller waiting is reserved inside overhead, without changing input plan',()=>{
 const before=structuredClone(p),r=allocateCloudCallerBudgetV2(p,c,1000,60000,900);
 assert.equal(r.stageSeconds,900);assert.equal(r.callerAllocatedMicroUsd,12612);
 assert.equal(r.totalOverheadMicroUsd,53230);assert.equal(r.plan.otherOverheadMicroUsd,13612);
 assert.deepEqual(p,before);
});
test('insufficient overhead, oversized duration, short wait and mutable ARN fail closed',()=>{
 assert.throws(()=>allocateCloudCallerBudgetV2(p,c,1000,50000,900),/overhead/);
 for(const x of [{timeoutSeconds:181},{timeoutSeconds:179},{functionArn:arn('caller').replace(':1',':latest')},
  {functionArn:arn('validator')},{maxInvocations:11}])assert.throws(()=>allocateCloudCallerBudgetV2(p,{...c,...x},1000,100000,900));
});
test('caller identity and invocation cap are bound and additional attempts are priced',()=>{
 const a=allocateCloudCallerBudgetV2(p,c,1000,100000,900);
 const b=allocateCloudCallerBudgetV2(p,{...c,maxInvocations:24},1000,100000,900);
 assert.equal(b.callerAllocatedMicroUsd,a.callerAllocatedMicroUsd*2);
 assert.notEqual(a.callerBindingHash,b.callerBindingHash);
 assert.notEqual(a.callerBindingHash,allocateCloudCallerBudgetV2(p,{...c,functionArn:arn('other')},1000,100000,900).callerBindingHash);
});
