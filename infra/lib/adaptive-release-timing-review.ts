/** LOCAL scenario comparison. Does not edit a deployed profile, pricing/grant,
 * user envelope or runtime package. Quantities are operating allowances, not
 * enforced billable-unit ceilings or an AWS startup SLA. */
import assert from 'node:assert/strict';
import {adaptiveOperatingEstimate} from './adaptive-operating-estimate.js';
import {adaptiveHostCostScenario,adaptiveGatewayItemSensitivity} from './adaptive-cost-inventory.js';
import {estimateEnvelope} from './execution-envelope.js';

export function reviewAdaptiveDeadlineScenario(config:any,choice:{maximumStarts:number;dispatchDeadlineSeconds:number;controllerIntervalSeconds:number}) {
  const old=adaptiveOperatingEstimate(config),a=config.adaptive,sizes=a.gatewayItemAllowances;
  assert.deepEqual(Object.keys(choice).sort(),['controllerIntervalSeconds','dispatchDeadlineSeconds','maximumStarts']);
  for(const n of Object.values(choice))assert(Number.isSafeInteger(n)&&n>0);
  assert(choice.maximumStarts>=2&&choice.maximumStarts<=8);assert(choice.dispatchDeadlineSeconds>=60&&choice.dispatchDeadlineSeconds<=600);
  assert(choice.controllerIntervalSeconds<=30);
  const progressIntervalMilliseconds=Math.ceil(choice.dispatchDeadlineSeconds*1000/(a.samples-2));
  assert(progressIntervalMilliseconds<=60000);
  const {reserveMicroUsd:_r,gatewayItemAllowances:_g,otherAllowances:_o,...hostInput}=a;
  const host=adaptiveHostCostScenario({...hostInput,starts:choice.maximumStarts});
  // This zero-time synthetic envelope ONLY reuses the pure rounded billing
  // formula. It is not serialized as a runnable rate snapshot or launch grant.
  const worker=estimateEnvelope({version:'14A.1',region:'us-east-1',environment:'dev',imageDigest:'sha256:'+'0'.repeat(64),
    maxTaskStarts:choice.maximumStarts,maxConcurrentTasks:2,taskDeadlineSeconds:choice.dispatchDeadlineSeconds,stopGraceSeconds:30,
    vcpu:1,memoryGiB:2,overheadMicroUsd:1,maximumMicroUsd:1000000},
    {id:'LOCAL_SENSITIVITY_NOT_RUN_AUTHORITY',validUntilEpochSeconds:1,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2},0);
  const workersMicroUsd=worker.reservedMicroUsd-1;
  const hostMicroUsd=host.microUsd-host.workersMicroUsd+workersMicroUsd;
  const gateway=adaptiveGatewayItemSensitivity({starts:choice.maximumStarts,samples:a.samples,sessionItemBytes:sizes.session,bootstrapItemBytes:sizes.bootstrap,
    grantItemBytes:sizes.grant,healthItemBytes:sizes.health,sampleItemBytes:sizes.sample,parentReserveMicroUsd:old.parentReserveMicroUsd,
    adaptiveComputeMicroUsd:hostMicroUsd,readNanoUsd:config.rates.dynamoReadNanoUsd,writeNanoUsd:config.rates.dynamoWriteNanoUsd});
  const otherServices={...old.otherServices,dynamodb:old.otherServices.dynamodb-old.gateway.microUsd+gateway.microUsd};
  const modelMicroUsd=hostMicroUsd+Object.values(otherServices).reduce((n,x)=>n+x,0);
  const fixedMicroUsd=modelMicroUsd-workersMicroUsd-host.lambdas.controller.microUsd;
  const maximumScheduleSeconds=a.ticks*a.controllerTimeoutSeconds+(a.ticks-1)*choice.controllerIntervalSeconds+a.completionTimeoutSeconds;
  return {schemaVersion:'14B.adaptive-deadline-sensitivity.1',choice,maximumTelemetrySamplesPerWorker:a.samples,progressIntervalMilliseconds,
    controllerTicks:a.ticks,earliestLastTickSeconds:(a.ticks-1)*choice.controllerIntervalSeconds,maximumScheduleSeconds,
    dispatchClockStartsBeforeEcsRunTask:true,workerBootstrapNeedsBeforeDispatchDeadline:true,workerSecondsAfterBootstrapGuaranteed:0,
    serialTwoPartitionStopAllowanceSeconds:2*worker.billableSecondsPerStart,
    earliestTickHorizonCoversTwoSerialStopAllowances:(a.ticks-1)*choice.controllerIntervalSeconds>=2*worker.billableSecondsPerStart,
    workersMicroUsd,lambdaProfiles:host.lambdas,transitionsMicroUsd:host.transitionsMicroUsd,gatewayItems:gateway.lines,otherServices,
    modelMicroUsd,parentReserveMicroUsd:old.parentReserveMicroUsd,adaptiveReserveMicroUsd:a.reserveMicroUsd,
    combinedReserveMicroUsd:old.parentReserveMicroUsd+a.reserveMicroUsd,
    combinedModelPlusParentReserveMicroUsd:old.parentReserveMicroUsd+modelMicroUsd,
    fitsExistingReserve:modelMicroUsd<=a.reserveMicroUsd&&old.parentReserveMicroUsd+a.reserveMicroUsd<=1000000,
    remainingAdaptiveModelMarginMicroUsd:a.reserveMicroUsd-modelMicroUsd,
    cost:{fixedMicroUsd,perTickMicroUsd:host.lambdas.controller.microUsd/a.ticks,perStartMicroUsd:workersMicroUsd/choice.maximumStarts,maximumMicroUsd:a.reserveMicroUsd},
    baselineOperatingAllowancesPreserved:true,allNonGatewayAllowancesUnchanged:true,
    requiresUserEnvelopeDecision:choice.maximumStarts!==8||choice.dispatchDeadlineSeconds!==60,
    fullServiceReviewPassed:false,awsStartupGuaranteed:false,financialPass:false,launchAuthorized:false};
}
