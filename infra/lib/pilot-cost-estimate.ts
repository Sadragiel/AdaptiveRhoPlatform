import assert from 'node:assert/strict';

export interface PilotCostEnvelopeV1 {
  schemaVersion:'pilot-cost-envelope.1';region:'us-east-1';
  maximumMicroUsd:number;technicalAdaptiveReserveMicroUsd:number;
  compute:{maximumTaskStarts:number;taskDeadlineSeconds:number;watchdogLagSeconds:number;
    stopGraceSeconds:number;vcpu:number;memoryGiB:number};
  quantities:{lambdaInvocations:number;lambdaBillableSeconds:number;lambdaMemoryMiB:number;
    stateTransitions:number;dynamoReadUnits:number;dynamoWriteUnits:number;s3Gets:number;s3Puts:number;
    kmsRequests:number;logIngestBytes:number;networkBytes:number;s3StorageBytesMonth:number;
    dynamoStorageBytesMonth:number;pitrBytesMonth:number;logsStorageBytesMonth:number;
    ecrExistingStorageBytesMonth:number;ecrIncrementalStorageBytesMonth:number};
  rates:{cpuMicroUsdPerSecond:number;memoryMicroUsdPerGiBSecond:number;ipv4MicroUsdPerSecond:number;
    lambdaMicroUsdPerGiBSecond:number;lambdaMicroUsdPerRequest:number;transitionMicroUsd:number;
    dynamoReadNanoUsd:number;dynamoWriteNanoUsd:number;s3GetNanoUsd:number;s3PutNanoUsd:number;
    kmsNanoUsd:number;logsIngestNanoUsdPerGB:number;networkNanoUsdPerGB:number;
    s3StorageNanoUsdPerGBMonth:number;dynamoStorageNanoUsdPerGBMonth:number;
    pitrNanoUsdPerGBMonth:number;logsStorageNanoUsdPerGBMonth:number;ecrStorageNanoUsdPerGBMonth:number};
  runtimeQuantityCapsEnforced:boolean;freshFinancialPreflightPassed:boolean;
  ecrStorageResolved:boolean;launchAuthorized:boolean;
}

const integer=(value:number,min=0)=>assert(Number.isSafeInteger(value)&&value>=min,'invalid pilot cost integer');
const micro=(units:number,nano:number,divisor=1)=>{
  integer(units);integer(nano);integer(divisor,1);
  return Number((BigInt(units)*BigInt(nano)+BigInt(divisor)*1000n-1n)/(BigInt(divisor)*1000n));
};

/** Offline upper-bound arithmetic for the frozen pilot topology. It never grants
 * funding or launch authority. Quantities are deliberately separate from rates
 * so the live gate can replace an expired price snapshot without changing the
 * scientific graph. */
export function estimatePilotCostV1(input:PilotCostEnvelopeV1){
  assert.equal(input.schemaVersion,'pilot-cost-envelope.1');assert.equal(input.region,'us-east-1');
  assert.deepEqual(Object.keys(input).sort(),['schemaVersion','region','maximumMicroUsd','technicalAdaptiveReserveMicroUsd',
    'compute','quantities','rates','runtimeQuantityCapsEnforced','freshFinancialPreflightPassed','ecrStorageResolved','launchAuthorized'].sort());
  for(const value of Object.values(input.compute))integer(value,1);
  for(const value of Object.values(input.quantities))integer(value,1);
  for(const value of Object.values(input.rates))integer(value,1);
  integer(input.maximumMicroUsd,1);integer(input.technicalAdaptiveReserveMicroUsd,1);
  assert.equal(input.compute.maximumTaskStarts,8);assert.equal(input.compute.taskDeadlineSeconds,120);
  assert.equal(input.compute.watchdogLagSeconds,60);assert.equal(input.compute.stopGraceSeconds,30);
  assert.equal(input.compute.vcpu,1);assert.equal(input.compute.memoryGiB,2);
  const billableSeconds=input.compute.taskDeadlineSeconds+input.compute.watchdogLagSeconds+input.compute.stopGraceSeconds;
  const perSecond=input.compute.vcpu*input.rates.cpuMicroUsdPerSecond+
    input.compute.memoryGiB*input.rates.memoryMicroUsdPerGiBSecond+input.rates.ipv4MicroUsdPerSecond;
  const lines=[
    {id:'fargate-including-retries',microUsd:input.compute.maximumTaskStarts*billableSeconds*perSecond},
    ...pricePilotServiceLines(input.quantities,input.rates),
  ];
  for(const line of lines)integer(line.microUsd);
  const pilotReserveMicroUsd=lines.reduce((sum,line)=>sum+line.microUsd,0);
  const arithmeticFits=pilotReserveMicroUsd<=input.maximumMicroUsd;
  const unresolved=[] as string[];
  if(!input.runtimeQuantityCapsEnforced)unresolved.push('runtime service-volume caps are not yet enforced');
  if(!input.freshFinancialPreflightPassed)unresolved.push('fresh account/dev budget and monthly-ledger preflight absent');
  if(!input.ecrStorageResolved)unresolved.push('actual retained ECR bytes and monthly background cost unresolved');
  if(!arithmeticFits)unresolved.push('pilot reserve exceeds frozen per-campaign ceiling');
  const existingEcrMonthlyMicroUsd=micro(input.quantities.ecrExistingStorageBytesMonth,input.rates.ecrStorageNanoUsdPerGBMonth,1_000_000_000);
  return Object.freeze({schemaVersion:'pilot-cost-estimate.1' as const,billableSecondsPerTask:billableSeconds,
    lines:Object.freeze(lines.map(line=>Object.freeze({...line}))),pilotReserveMicroUsd,maximumMicroUsd:input.maximumMicroUsd,
    pilotHeadroomMicroUsd:input.maximumMicroUsd-pilotReserveMicroUsd,
    technicalAdaptiveReserveMicroUsd:input.technicalAdaptiveReserveMicroUsd,
    combinedNewWorkMicroUsd:pilotReserveMicroUsd+input.technicalAdaptiveReserveMicroUsd,
    arithmeticFits,financialPass:arithmeticFits&&unresolved.length===0&&input.launchAuthorized,
    existingEcrMonthlyMicroUsd,invoiceCeilingGuaranteed:false,launchAuthorized:input.launchAuthorized&&unresolved.length===0,
    unresolved:Object.freeze(unresolved)});
}

/** Same unit conversion used for the historical estimate and the new pilot's
 * service lines. The caller supplies already scoped quantities and rates. */
export function pricePilotServiceLines(quantities:PilotCostEnvelopeV1['quantities'],rates:PilotCostEnvelopeV1['rates']){
  const lines=[
    {id:'lambda-duration',microUsd:Math.ceil(quantities.lambdaInvocations*quantities.lambdaBillableSeconds*
      quantities.lambdaMemoryMiB*rates.lambdaMicroUsdPerGiBSecond/1024)},
    {id:'lambda-requests',microUsd:quantities.lambdaInvocations*rates.lambdaMicroUsdPerRequest},
    {id:'step-functions',microUsd:quantities.stateTransitions*rates.transitionMicroUsd},
    {id:'dynamodb-reads',microUsd:micro(quantities.dynamoReadUnits,rates.dynamoReadNanoUsd)},
    {id:'dynamodb-writes',microUsd:micro(quantities.dynamoWriteUnits,rates.dynamoWriteNanoUsd)},
    {id:'s3-gets',microUsd:micro(quantities.s3Gets,rates.s3GetNanoUsd)},
    {id:'s3-puts',microUsd:micro(quantities.s3Puts,rates.s3PutNanoUsd)},
    {id:'kms',microUsd:micro(quantities.kmsRequests,rates.kmsNanoUsd)},
    {id:'logs-ingest',microUsd:micro(quantities.logIngestBytes,rates.logsIngestNanoUsdPerGB,1_000_000_000)},
    {id:'network',microUsd:micro(quantities.networkBytes,rates.networkNanoUsdPerGB,1_000_000_000)},
    {id:'s3-first-month',microUsd:micro(quantities.s3StorageBytesMonth,rates.s3StorageNanoUsdPerGBMonth,1_000_000_000)},
    {id:'dynamodb-first-month',microUsd:micro(quantities.dynamoStorageBytesMonth,rates.dynamoStorageNanoUsdPerGBMonth,1_000_000_000)},
    {id:'pitr-first-month',microUsd:micro(quantities.pitrBytesMonth,rates.pitrNanoUsdPerGBMonth,1_000_000_000)},
    {id:'logs-first-month',microUsd:micro(quantities.logsStorageBytesMonth,rates.logsStorageNanoUsdPerGBMonth,1_000_000_000)},
    {id:'ecr-incremental-first-month',microUsd:micro(quantities.ecrIncrementalStorageBytesMonth,rates.ecrStorageNanoUsdPerGBMonth,1_000_000_000)},
  ];
  for(const line of lines)integer(line.microUsd);
  return lines;
}
