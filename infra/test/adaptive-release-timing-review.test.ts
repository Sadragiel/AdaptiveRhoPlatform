import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {reviewAdaptiveDeadlineScenario} from '../lib/adaptive-release-timing-review.js';
import {adaptiveOperatingEstimate} from '../lib/adaptive-operating-estimate.js';
const config=()=>JSON.parse(readFileSync(join(__dirname,'../../configs/adaptive-operating-budget-review-20260917.json'),'utf8'));
const choice={maximumStarts:8,dispatchDeadlineSeconds:60,controllerIntervalSeconds:30};
test('current scenario reproduces unchanged draft cost and eight-sample coverage',()=>{
  const c=config(),before=structuredClone(c),r=reviewAdaptiveDeadlineScenario(c,choice);
  assert.deepEqual(c,before);assert.equal(r.modelMicroUsd,166116);assert.equal(r.combinedReserveMicroUsd,999440);
  assert.equal(r.progressIntervalMilliseconds,10000);assert.equal(r.maximumScheduleSeconds,1335);
  assert.equal(r.earliestLastTickSeconds,210);assert.equal(r.serialTwoPartitionStopAllowanceSeconds,300);
  assert.equal(r.earliestTickHorizonCoversTwoSerialStopAllowances,false);assert.equal(r.workerSecondsAfterBootstrapGuaranteed,0);
  assert.equal(r.requiresUserEnvelopeDecision,false);assert.equal(r.financialPass,false);assert.equal(r.launchAuthorized,false);
});
test('eight starts at120seconds cannot be squeezed into existing reservation',()=>{
  const r=reviewAdaptiveDeadlineScenario(config(),{...choice,dispatchDeadlineSeconds:120});
  assert.equal(r.modelMicroUsd,174756);assert.equal(r.fitsExistingReserve,false);
  assert.equal(r.combinedModelPlusParentReserveMicroUsd,1007196);assert.equal(r.progressIntervalMilliseconds,20000);
});
test('six starts at120seconds preserve all non-gateway service allowances and fit arithmetic without financial PASS',()=>{
  const c=config(),old=adaptiveOperatingEstimate(c),r=reviewAdaptiveDeadlineScenario(c,{...choice,maximumStarts:6,dispatchDeadlineSeconds:120});
  assert.equal(r.maximumTelemetrySamplesPerWorker,8);assert.equal(r.progressIntervalMilliseconds,20000);
  assert.equal(r.workersMicroUsd,22680);assert.equal(r.cost.perStartMicroUsd,3780);assert.equal(r.fitsExistingReserve,true);
  for(const service of ['s3','kms','logs','network','retention'] as const)assert.equal(r.otherServices[service],old.otherServices[service]);
  assert.equal(r.otherServices.dynamodb-r.gatewayItems.reduce((n,x)=>n+x.microUsd,0),old.otherServices.dynamodb-old.gateway.microUsd);
  assert.equal(r.requiresUserEnvelopeDecision,true);assert.equal(r.financialPass,false);assert.equal(r.awsStartupGuaranteed,false);
});
test('telemetry coverage inequality holds at every supported deadline projection',()=>{
  for(const seconds of [60,61,120,180,360]){const r=reviewAdaptiveDeadlineScenario(config(),{...choice,dispatchDeadlineSeconds:seconds});
    assert(2+Math.ceil(seconds*1000/r.progressIntervalMilliseconds)<=8);assert.equal(r.controllerTicks,8);}
});
test('invalid/excess starts, unbounded time, incomplete keys and telemetry overflow refused',()=>{
  for(const bad of [{...choice,maximumStarts:9},{...choice,maximumStarts:1},{...choice,dispatchDeadlineSeconds:0},{...choice,controllerIntervalSeconds:31},
    {...choice,dispatchDeadlineSeconds:600},{...choice,extra:1}])assert.throws(()=>reviewAdaptiveDeadlineScenario(config(),bad));
});
