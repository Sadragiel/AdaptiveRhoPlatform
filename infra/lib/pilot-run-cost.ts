/** Pilot-specific review layered on the existing durable campaign budget. The
 * larger durable reservation is intentional; the itemized estimate remains a
 * planning value, never an invoice ceiling. */
import assert from 'node:assert/strict';
import {reviewScientificBudgetCompositionV2} from './scientific-budget-composition-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import type {ScientificOperatorPlanV2} from './scientific-operator-sequence-v2.js';
import {estimatePilotCommissioningCostV2,freezePilotReductionCostV2,pilotTimingProfileSha256V2,
 type PilotCommissioningCostInputV2} from './pilot-commissioning-cost-v2.js';

export function pilotRunCostV1(b:ScientificOperatorPlanV2['budget'],estimate:any,now:number){
 const c=reviewScientificBudgetCompositionV2({...b,now}),e=structuredClone(estimate),g=b.launch;
 assert.equal(e.schemaVersion,'pilot-cost-estimate.1');assert.equal(e.pilotReserveMicroUsd,465090);
 assert.equal(e.maximumMicroUsd,1000000);assert.equal(e.existingEcrMonthlyMicroUsd,1352395);
 assert.equal(e.arithmeticFits,true);assert.equal(e.invoiceCeilingGuaranteed,false);assert.equal(e.launchAuthorized,false);
 assert.deepEqual(e.unresolved,['fresh account/dev budget and monthly-ledger reservation preflight is not a funding PASS']);
 assert.match(g.campaignId,/^(?:v2-pilot-[A-Za-z0-9._-]+|v2-adaptive-e2e-[0-9]{14})$/);assert.match(g.configurationHash,/^sha256:[a-f0-9]{64}$/);
 assert.equal(b.envelope.maxTaskStarts,8);assert.equal(b.envelope.maxConcurrentTasks,2);assert.equal(b.envelope.maxExecutionStarts,3);
 assert.equal(b.envelope.vcpu,1);assert.equal(b.envelope.memoryGiB,2);assert.equal(b.envelope.stopGraceSeconds,30);
 assert(scientificStagesV2.every(s=>b.envelope.stages[s].taskDeadlineSeconds===120));
 const python=b.envelope.stages.generation.imageDigest,execution=b.envelope.stages.execution.imageDigest;
 assert.notEqual(python,execution);assert(scientificStagesV2.every(s=>b.envelope.stages[s].imageDigest===(s==='execution'?execution:python)));
 assert(c.campaignReservedMicroUsd>=e.pilotReserveMicroUsd&&c.campaignReservedMicroUsd<=1_000_000);
 return Object.freeze({schema:'pilot-run-cost.1',campaign:g.campaignId,configurationHash:g.configurationHash,
  itemizedEstimate:e,durableReservationMicroUsd:c.campaignReservedMicroUsd,
  reserveHeadroomMicroUsd:c.campaignReservedMicroUsd-e.pilotReserveMicroUsd,
  budgetEvidenceMaximumAgeSeconds:86400 as const,monthlyBackgroundAllowanceMicroUsd:2_000_000,
  monthlyTaxAndUncertaintyAllowanceMicroUsd:2_000_000,invoiceCeilingGuaranteed:false,launchAuthorized:false});
}

export function pilotRunCostV2(b:ScientificOperatorPlanV2['budget'],input:PilotCommissioningCostInputV2,
 frozenQuote:unknown,profileHash:string,now:number){
 const c=reviewScientificBudgetCompositionV2({...b,now}),cost=estimatePilotCommissioningCostV2(input);
 const g=b.launch, binding=b.envelope.pilotTiming;
 assert(binding&&binding.version==='14B.pilot-timing.3'&&binding.version===input.timingBindingVersion);
 assert.equal(input.timing.campaign,g.campaignId);
 assert.equal(pilotTimingProfileSha256V2(binding.timing,binding.version),cost.timingProfileSha256);
 assert.equal(input.rateId,g.rateId);
 assert.equal(input.rates.cpuMicroUsdPerSecond,b.rates.cpuMicroUsdPerSecond);
 assert.equal(input.rates.memoryMicroUsdPerGiBSecond,b.rates.memoryMicroUsdPerGiBSecond);
 assert.equal(input.rates.ipv4MicroUsdPerSecond,b.rates.ipv4MicroUsdPerSecond);
 assert.equal(input.rates.lambdaMicroUsdPerGiBSecond,g.microUsdPerGiBSecond);
 assert.equal(input.rates.lambdaMicroUsdPerRequest,g.microUsdPerRequest);
 assert.equal(input.rates.transitionMicroUsd,g.microUsdPerTransition);
 assert.equal(input.maximumMicroUsd,b.envelope.maximumMicroUsd);
 assert.equal(b.envelope.stopGraceSeconds,30);
 const python=b.envelope.stages.generation.imageDigest, execution=b.envelope.stages.execution.imageDigest;
 assert.notEqual(python,execution);
 for(const stage of scientificStagesV2){
  assert.equal(b.envelope.stages[stage].imageDigest,stage==='execution'?execution:python);
  assert.equal(b.envelope.stages[stage].taskDeadlineSeconds,stage==='execution'?binding.timing.workerSeconds:input.shortWorkerSeconds);
 }
 assert.deepEqual(frozenQuote,freezePilotReductionCostV2(input,profileHash),'reducer and operator cost differ');
 assert(c.campaignReservedMicroUsd>=cost.pilotReserveMicroUsd,'durable reserve does not cover the commissioned cost');
 return Object.freeze({schema:'pilot-run-cost.2' as const,campaign:g.campaignId, configurationHash:g.configurationHash,
  itemizedEstimate:cost,durableReservationMicroUsd:c.campaignReservedMicroUsd,
  reserveHeadroomMicroUsd:c.campaignReservedMicroUsd-cost.pilotReserveMicroUsd,
  invoiceCeilingGuaranteed:false as const,launchAuthorized:false as const});
}