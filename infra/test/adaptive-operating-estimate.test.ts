import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {adaptiveOperatingEstimate} from '../lib/adaptive-operating-estimate.js';
import {allocateAdaptiveAdmissionBudget} from '../lib/adaptive-admission-budget.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
const config=()=>JSON.parse(readFileSync(resolve(__dirname,'../../configs/adaptive-operating-budget-review-20260917.json'),'utf8'));
test('disjoint full service-family estimate fits arithmetic but never asserts invoice/financial PASS',()=>{
 const r=adaptiveOperatingEstimate(config());assert.equal(r.adaptiveModelMicroUsd,166116);
 assert.equal(r.combinedReserveMicroUsd,999440);assert.equal(r.arithmeticFits,true);
 assert.deepEqual(r.otherServices,{dynamodb:30638,s3:2100,kms:3000,logs:6000,network:2880,retention:3010});
 assert.equal(r.financialPass,false);assert.equal(r.launchAuthorized,false);assert.equal(r.dpVolume.maximumPutAttempts,2304);
 assert.equal(r.dpExampleAt2KiBItems.writeUnits,4608);assert.equal(r.cost.fixedMicroUsd,135324);
 assert.equal(r.parentModelMicroUsd,830436);assert.equal(r.parentRoutingMicroUsd,3300);assert.equal(r.parentPitrMicroUsd,4000);
 assert.equal(r.defaultPolicyCompatibility.status,'REJECT_FOR_SCALE_UP_ACCEPTANCE');
 assert.equal(r.defaultPolicyCompatibility.fixedReservationAlreadyTriggersScaleDown,true);
});
test('candidate uses the existing admission allocator without raising or weakening its cap',async()=>{
 const c=config(),r=adaptiveOperatingEstimate(c),{scope}=await controllerFixture();
 // Pure arithmetic parity with an explicitly synthetic identity, not a real grant/capsule.
 scope.maximumStarts=8;scope.maximumSamples=8;scope.maximumTicks=8;scope.deadline=4600;
 scope.runtime.taskSeconds=60;scope.runtime.stopGraceSeconds=30;scope.cost={evidenceHash:scope.cost.evidenceHash,...r.cost};
 const lambdas=Object.fromEntries(Object.entries(r.host.lambdas).map(([k,{microUsd,...v}])=>[k,v]));
 const a=allocateAdaptiveAdmissionBudget({schemaVersion:'14B.adaptive-admission-budget.1',evidenceHash:scope.cost.evidenceHash,
  windowStart:1000,deadline:4600,rates:{id:'SYNTHETIC_IDENTITY_ARITHMETIC_ONLY',validUntilEpochSeconds:5000,
   cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2},lambdaGiBSecondMicroUsd:17,
  lambdaRequestMicroUsd:1,transitionMicroUsd:25,lambdas:lambdas as any,maximumTransitions:36,otherServices:r.otherServices},scope,r.parentReserveMicroUsd,1000);
 assert.equal(a.modelMinimumMicroUsd,166116);assert.equal(a.combinedReservedMicroUsd,999440);assert.equal(a.launchAuthorized,false);
});

test('nested parent slack cannot underfund preserved lines or additional PITR',()=>{
 const c=config();c.parentAllocations.launchOtherMicroUsd=423000;
 assert.throws(()=>adaptiveOperatingEstimate(c));
});
test('increased consumption cannot be hidden by arithmetic verdict',()=>{
 const c=config();c.adaptive.otherAllowances.dynamoWriteUnits=24000;
 assert.equal(adaptiveOperatingEstimate(c).arithmeticFits,false);
});
test('unapproved samples, cap increase, zero allocations or false evidence claims refused',()=>{
 for(const change of [(c:any)=>c.adaptive.samples=16,(c:any)=>c.maximumCombinedMicroUsd=2000000,
  (c:any)=>c.adaptive.otherAllowances.kmsRequests=0,(c:any)=>c.allVolumesProvenByLocalTrace=true]){
   const c=config();change(c);assert.throws(()=>adaptiveOperatingEstimate(c));
 }
});
