import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {estimatePilotCostV1,type PilotCostEnvelopeV1} from '../lib/pilot-cost-estimate.js';
const input=()=>JSON.parse(readFileSync('../configs/pilot/cost-envelope-draft-v1.json','utf8')) as PilotCostEnvelopeV1;
test('pilot estimate itemizes the complete frozen eight-start topology without granting authority',()=>{
  const result=estimatePilotCostV1(input());
  assert.equal(result.billableSecondsPerTask,210);assert.equal(result.lines[0].microUsd,30240);
  assert.equal(result.pilotReserveMicroUsd,465090);assert.equal(result.pilotHeadroomMicroUsd,534910);
  assert.equal(result.combinedNewWorkMicroUsd,632090);assert.equal(result.existingEcrMonthlyMicroUsd,1352395);assert.equal(result.arithmeticFits,true);
  assert.equal(result.financialPass,false);assert.equal(result.launchAuthorized,false);assert.equal(result.unresolved.length,1);
});
test('quantity drift or apparent arithmetic cannot silently become financial PASS',()=>{
  const x=input();x.compute.maximumTaskStarts=191;assert.throws(()=>estimatePilotCostV1(x));
  const y=input();y.runtimeQuantityCapsEnforced=true;y.freshFinancialPreflightPassed=true;y.ecrStorageResolved=true;
  assert.equal(estimatePilotCostV1(y).financialPass,false);
});
