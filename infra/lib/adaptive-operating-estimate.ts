import assert from 'node:assert/strict';
import {adaptiveHostCostScenario, adaptiveGatewayItemSensitivity} from './adaptive-cost-inventory.js';
import {costMicroUsdV2, distinguishedPointRequestVolumeV2} from './scientific-request-volume-v2.js';

/** An approval-visible, non-overlapping operating estimate. All quantity
 * allowances remain explicit hypotheses; this cannot return financial PASS.
 * Positive arithmetic does not promote a local fixture into AWS evidence. */
export function adaptiveOperatingEstimate(c: any) {
  assert.equal(c.schemaVersion, '14B.adaptive-operating-budget-review.1');
  assert.equal(c.status, 'LOCAL_OPERATING_ESTIMATE_NOT_RUN_AUTHORITY');
  assert.equal(c.region, 'us-east-1'); assert.equal(c.maximumCombinedMicroUsd, 1000000);
  assert.equal(c.quantityLimitsEnforcedByRuntime, false); assert.equal(c.allVolumesProvenByLocalTrace, false);
  assert.equal(c.freshFinancialPreflightPassed, false); assert.equal(c.launchAuthorized, false);
  for (const group of [c.parentAllocations,c.parentAdditional,c.adaptive.gatewayItemAllowances,c.adaptive.otherAllowances,c.rates])
    for (const n of Object.values(group)) assert(Number.isSafeInteger(n) && (n as number)>0);
  const a=c.adaptive, p=c.rates, v=a.otherAllowances, sizes=a.gatewayItemAllowances;
  const parentMicroUsd=73440+c.parentAllocations.overheadMicroUsd;
  const parentRoutingMicroUsd=costMicroUsdV2(c.parentAdditional.registryStrongReads*Math.ceil(c.parentAdditional.registryItemBytes/4096),p.dynamoReadNanoUsd);
  const parentPitrMicroUsd=costMicroUsdV2(c.parentAdditional.pitrBytesMonth,p.pitrNanoUsdPerGBMonth,1e9);
  const parentModelMicroUsd=823136+parentRoutingMicroUsd+parentPitrMicroUsd;
  const allocations=c.parentAllocations;
  assert(39618+allocations.validatorOtherMicroUsd<=allocations.overheadMicroUsd);
  assert.equal(allocations.observerAvailableMicroUsd+allocations.remainingServicesMicroUsd,allocations.validatorOtherMicroUsd);
  assert(154434<=allocations.observerAvailableMicroUsd);
  assert(139555+allocations.launchOtherMicroUsd<=allocations.remainingServicesMicroUsd);
  assert(416089+parentRoutingMicroUsd+parentPitrMicroUsd<=allocations.launchOtherMicroUsd);
  assert(parentModelMicroUsd<=parentMicroUsd);
  assert.equal(a.starts,8); assert.equal(a.samples,8); assert.equal(a.ticks,8);
  assert.equal(a.windowSeconds,3600); assert.equal(a.reserveMicroUsd,167000);
  const {reserveMicroUsd,gatewayItemAllowances,otherAllowances,...hostInput}=a;
  const host=adaptiveHostCostScenario(hostInput);
  const gateway=adaptiveGatewayItemSensitivity({starts:a.starts,samples:a.samples,
    sessionItemBytes:sizes.session,bootstrapItemBytes:sizes.bootstrap,grantItemBytes:sizes.grant,
    healthItemBytes:sizes.health,sampleItemBytes:sizes.sample,parentReserveMicroUsd:parentMicroUsd,
    adaptiveComputeMicroUsd:host.microUsd,readNanoUsd:p.dynamoReadNanoUsd,writeNanoUsd:p.dynamoWriteNanoUsd});
  const line=(id:string,service:string,units:number,nano:number,divisor=1)=>({id,service,units,nanoUsdPerUnit:nano,divisor,microUsd:costMicroUsdV2(units,nano,divisor)});
  const lines=[
    line('non-gateway-read-units','dynamodb',v.dynamoReadUnits,p.dynamoReadNanoUsd),
    line('non-gateway-write-units-including-DP','dynamodb',v.dynamoWriteUnits,p.dynamoWriteNanoUsd),
    line('get-head','s3',v.s3GetsAndHeads,p.s3GetNanoUsd),line('put','s3',v.s3Puts,p.s3PutNanoUsd),
    line('kms-operational','kms',v.kmsRequests,p.kmsNanoUsd),
    line('logs-ingest','logs',v.logIngestBytes,p.logsIngestNanoUsdPerGB,1e9),
    line('logs-diagnostic-allowance','logs',1,v.logsDiagnosticMicroUsd*1000),
    line('network-operational','network',v.networkBytes,p.networkNanoUsdPerGB,1e9),
    line('s3-first-month','retention',v.s3BytesMonth,p.s3StorageNanoUsdPerGBMonth,1e9),
    line('dynamodb-first-month','retention',v.dynamoBytesMonth,p.dynamoStorageNanoUsdPerGBMonth,1e9),
    line('control-table-PITR-first-month','retention',v.dynamoBytesMonth,p.pitrNanoUsdPerGBMonth,1e9),
    line('logs-first-month','retention',v.logsBytesMonth,p.logsStorageNanoUsdPerGBMonth,1e9),
  ];
  const otherServices={dynamodb:gateway.microUsd,s3:0,kms:0,logs:0,network:0,retention:0};
  for(const l of lines)otherServices[l.service as keyof typeof otherServices]+=l.microUsd;
  const modelMicroUsd=host.microUsd+Object.values(otherServices).reduce((n,v)=>n+v,0);
  const combined=parentMicroUsd+a.reserveMicroUsd;
  const dp=distinguishedPointRequestVolumeV2(64,2,3,8);
  const fixedMicroUsd=modelMicroUsd-host.workersMicroUsd-host.lambdas.controller.microUsd;
  return {schemaVersion:'14B.adaptive-operating-estimate.1',host,gateway,lines,otherServices,
    adaptiveModelMicroUsd:modelMicroUsd,adaptiveReserveMicroUsd:a.reserveMicroUsd,parentReserveMicroUsd:parentMicroUsd,
    parentModelMicroUsd,parentRoutingMicroUsd,parentPitrMicroUsd,
    combinedReserveMicroUsd:combined,arithmeticFits:modelMicroUsd<=a.reserveMicroUsd&&combined<=1000000,
    dpVolume:dp,dpExampleAt2KiBItems:{writeUnits:2*dp.maximumPutAttempts,readUnits:dp.maximumStrongGetAttempts,
      semantics:'item-size hypothesis, inside non-gateway allowance, not added a second time'},
    cost:{fixedMicroUsd,
      perTickMicroUsd:host.lambdas.controller.microUsd/a.ticks,perStartMicroUsd:host.workersMicroUsd/a.starts,maximumMicroUsd:a.reserveMicroUsd},
    defaultPolicyCompatibility:{scaleDownFraction:0.8,fixedReservationFraction:fixedMicroUsd/a.reserveMicroUsd,
      fixedReservationAlreadyTriggersScaleDown:fixedMicroUsd*5>=a.reserveMicroUsd*4,
      status:fixedMicroUsd*5>=a.reserveMicroUsd*4?'REJECT_FOR_SCALE_UP_ACCEPTANCE':'REQUIRES_BEHAVIORAL_TEST'},
    financialPass:false,invoiceCeilingGuaranteed:false,launchAuthorized:false,
    outstanding:['Verify full remaining host/DP billable units and item sizes against the operational allowances; one local scenario is not exhaustive.',
      'Full fixed service reservation is fed into the default 80% scaling heuristic; repair/review this coupling before accepting the cost candidate.',
      'Verify actual network topology against the reviewed us-east-1 internet-rate allowance; no NAT/ALB/new custom metrics.',
      'Eight controller ticks are a cost scenario, not the user-approved telemetry cap or a measured Fargate readiness/completion guarantee. Verify scheduling separately.',
      'Fresh account/dev budgets, installed profiles, rate expiry and deadline alignment.',
      'Deployment, image/ZIP storage, idle watchdog and subsequent months belong to monthly background, not this one-run reserve.']};
}
