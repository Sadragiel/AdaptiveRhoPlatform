import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateValidatorBudgetV2, type ValidatorBudgetV2 } from '../lib/scientific-validator-budget-v2.js';
const plan: ValidatorBudgetV2 = { functionArn:'arn:aws:lambda:us-east-1:000000000000:function:test:1',
  codeHash:'sha256:'+'a'.repeat(64),scopeHash:'sha256:'+'b'.repeat(64),memoryMiB:2048,
  timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:'synthetic-test-only',rateValidUntil:1000,
  microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
  finalizer:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
    workerWindowSeconds:600,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15} };
test('six allocations fit inside existing overhead without monthly double debit', () => {
  const value=allocateValidatorBudgetV2(plan,50000,900);
  assert.equal(value.perInvocationMicroUsd,3601); assert.equal(value.allocatedMicroUsd,39618);
});
test('insufficient overhead, expired rates, unpinned version and zero init reserve rejected', () => {
  assert.throws(()=>allocateValidatorBudgetV2(plan,22000,900));
  for (const changed of [{rateValidUntil:899},{functionArn:plan.functionArn.replace(':1',':latest')},
    {billedInitAllowanceSeconds:0},{memoryMiB:4096}])
    assert.throws(()=>allocateValidatorBudgetV2({...plan,...changed} as ValidatorBudgetV2,50000,900));
});
test('scope and rate changes alter allocation identity', () => {
  const old=allocateValidatorBudgetV2(plan,50000,900).planHash;
  assert.notEqual(old,allocateValidatorBudgetV2({...plan,scopeHash:'sha256:'+'c'.repeat(64)},50000,900).planHash);
});
