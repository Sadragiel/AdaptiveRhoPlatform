import {test} from 'node:test';import assert from 'node:assert/strict';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
export const observerTestPlan:ObserverBudgetV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:1',workflowVersionArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-observer:1',memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC-NOT-AWS-QUOTE',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25};
test('observer budget counts all six bounded workflows and refuses insufficient reserve',()=>{
 const a=allocateObserverBudgetV2(observerTestPlan,200000,2000);
 assert.equal(a.maxCalls,384);assert.equal(a.maxTransitions,1554);assert.equal(a.reservedMicroUsd,154434);
 assert.throws(()=>allocateObserverBudgetV2(observerTestPlan,50000,2000));
 assert.throws(()=>allocateObserverBudgetV2({...observerTestPlan,rateValidUntil:1999},200000,2000));
 assert.notEqual(a.planHash,allocateObserverBudgetV2({...observerTestPlan,microUsdPerTransition:26},200000,2000).planHash);
});
