import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateAdaptiveAdmissionBudget} from '../lib/adaptive-admission-budget.js';
import {admissionFixture} from './fixtures/adaptive-admission.js';
const fixture=admissionFixture();
test('full additional allocation is disjoint, conservative and does not authorize launches',async()=>{
 const f=await fixture,s=JSON.parse(f.prepared.artifacts['controller-scope.json']),a=allocateAdaptiveAdmissionBudget(f.budget,s,f.review.parentReservedMicroUsd,f.now);
 assert.equal(a.additionalReservedMicroUsd,100000);assert.equal(a.combinedReservedMicroUsd,f.review.parentReservedMicroUsd+100000);
 assert.ok(a.modelMinimumMicroUsd<a.additionalReservedMicroUsd);assert.equal(a.launchAuthorized,false);assert.equal(a.billingVerified,false);assert.equal(a.refundMicroUsd,0);
 assert.deepEqual(a,allocateAdaptiveAdmissionBudget(f.budget,s,f.review.parentReservedMicroUsd,f.now+1));
});
const mutations:Record<string,(p:any,s:any)=>void>={
 missingService:p=>{delete p.otherServices.kms;},zeroService:p=>{p.otherServices.network=0;},unknownService:p=>{p.otherServices.freeMoney=1;},
 staleRates:p=>{p.rates.validUntilEpochSeconds=1500;},cheapWorker:p=>{p.rates.cpuMicroUsdPerSecond=0;},underfundedWorker:(_p,s)=>{s.cost.perStartMicroUsd=1;},
 underfundedController:(_p,s)=>{s.cost.perTickMicroUsd=1;},underfundedFixed:(_p,s)=>{s.cost.fixedMicroUsd=1;},
 gatewayCount:p=>{p.lambdas.gateway.calls--;},watchdogCount:p=>{p.lambdas.watchdog.calls--;},controllerCount:p=>{p.lambdas.controller.calls=9;},
 completionMissing:p=>{p.lambdas.completion.calls=0;},initialization:p=>{p.lambdas.admission.initializationSeconds=0;},
 unsafeMemory:p=>{p.lambdas.controller.memoryMiB=Number.MAX_SAFE_INTEGER;},transitions:p=>{p.maximumTransitions=24;},
 wrongEvidence:p=>{p.evidenceHash='sha256:'+'9'.repeat(64);},unknownField:p=>{p.freeTier=true;},fractional:p=>{p.lambdaRequestMicroUsd=0.2;},
 futureWindow:p=>{p.windowStart=1002;},deadline:p=>{p.deadline=1999;},inflatedService:p=>{p.otherServices.logs=1000000;},
};
for(const[name,mutate]of Object.entries(mutations))test('budget refuses '+name,async()=>{const f=await fixture,p=structuredClone(f.budget),s=JSON.parse(f.prepared.artifacts['controller-scope.json']);
 mutate(p,s);assert.throws(()=>allocateAdaptiveAdmissionBudget(p,s,f.review.parentReservedMicroUsd,f.now));});
test('combined $1 experiment cap includes the original nonrefundable reservation',async()=>{const f=await fixture,s=JSON.parse(f.prepared.artifacts['controller-scope.json']);
 assert.throws(()=>allocateAdaptiveAdmissionBudget(f.budget,s,900001,f.now));assert.equal(allocateAdaptiveAdmissionBudget(f.budget,s,900000,f.now).combinedReservedMicroUsd,1000000);});
