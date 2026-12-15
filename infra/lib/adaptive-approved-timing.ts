/** LOCAL release projection. This file is not a deployed host, grant writer,
 * price refresh or permission to deploy/run. Historical publication bytes stay
 * frozen; only the explicit 6-start/120-second decision is adopted here. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {reviewAdaptiveDeadlineScenario} from './adaptive-release-timing-review.js';
import {validateAdaptiveRuntime} from './adaptive-task-lifecycle.js';
import type {AdaptiveScientificPreparation} from './adaptive-scientific-preparation.js';
import type {AdaptiveRegistryDeploymentProfile} from './adaptive-registered-hosts.js';
import type {AdaptiveAdmissionBudget} from './adaptive-admission-budget.js';
import type {AdaptiveLaunchEnvelope} from './adaptive-launch-coordinator.js';
import {validateReservedOverheadPolicy} from './adaptive-controller-scope.js';

export const priorTechnicalEnvelopeHash='sha256:fd1d0e444356df0189f3ee868fe34da61d8701b354350cdd28a92b811a7502cd';
export const priorOperatingReviewHash='sha256:2cf08665aff5ab2aa714b12e78ad175915683f04b38112d842dc556d16ef6982';
export interface AdaptiveTimingDecisionInputs {decision:Uint8Array;prior:Uint8Array;operating:Uint8Array}
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const parsed=(b:Uint8Array)=>JSON.parse(Buffer.from(b).toString('utf8'));
const timing={dispatchDeadlineSeconds:120,stopGraceSeconds:30,progressIntervalMilliseconds:20000,
  includesContainerStartup:true,guaranteedComputeSeconds:0};

export function adoptApprovedAdaptiveTiming(i:AdaptiveTimingDecisionInputs,controllerIntervalSeconds=30){
  assert.deepEqual(Object.keys(i).sort(),['decision','operating','prior']);
  assert.equal(contentHash(i.prior),priorTechnicalEnvelopeHash,'historical technical envelope changed');
  assert.equal(contentHash(i.operating),priorOperatingReviewHash,'historical operating review changed');
  const prior=parsed(i.prior),decision=parsed(i.decision),expected={...prior,
    schemaVersion:'14B.adaptive-technical-envelope.2',supersedesEnvelopeHash:priorTechnicalEnvelopeHash,
    adaptive:{...prior.adaptive,maximumWorkerStarts:6},timing};
  assert.deepEqual(decision,expected,'outside the approved local timing decision');
  const scenario=reviewAdaptiveDeadlineScenario(parsed(i.operating),{maximumStarts:6,dispatchDeadlineSeconds:120,controllerIntervalSeconds});
  assert.equal(scenario.progressIntervalMilliseconds,timing.progressIntervalMilliseconds);
  assert.equal(scenario.fitsExistingReserve,true);assert.equal(scenario.financialPass,false);
  const decisionHash=contentHash(i.decision),evidenceHash=hash({decisionHash,operatingHash:priorOperatingReviewHash,scenario});
  return {decision,decisionHash,operatingHash:priorOperatingReviewHash,scenario,evidenceHash,
    status:'LOCAL_TIMING_DECISION_ADOPTED_NOT_FINANCIAL_PASS' as const,requiresUserEnvelopeDecision:false,
    fullFinancialReviewPassed:false,publicationAuthorized:false,deploymentAuthorized:false,launchAuthorized:false};
}

/** Environment projection only; task ARN, digest, inventory and all scientific
 * identities stay as supplied. Caller must separately rebuild the inventory and
 * obtain actual worker readback before the existing renewal composer can run. */
export function projectApprovedAdaptiveRuntimeTiming(p:AdaptiveRegistryDeploymentProfile,i:AdaptiveTimingDecisionInputs){
  const r=adoptApprovedAdaptiveTiming(i);assert.equal(p.schemaVersion,'14B.adaptive-registry-deployment.2');
  validateAdaptiveRuntime(p.runtime);assert.equal(p.runtime.taskSeconds,60);assert.equal(p.runtime.stopGraceSeconds,30);
  const profile=structuredClone(p);profile.runtime.taskSeconds=r.decision.timing.dispatchDeadlineSeconds;
  validateAdaptiveRuntime(profile.runtime);
  return {profile,decisionHash:r.decisionHash,requiresRenewedInventory:true,deployable:false,launchAuthorized:false};
}

/** Local draft for the SAME scientific preparation. No deadline renewal, peer
 * version prediction, science changes or scheduler extension. Fresh telemetry
 * allowance covers one report period plus one poll; actual delay can still make
 * a report stale. Alignment tolerance and controller logic are unchanged. */
export function projectApprovedAdaptivePreparationTiming(s:AdaptiveScientificPreparation,i:AdaptiveTimingDecisionInputs){
  const r=adoptApprovedAdaptiveTiming(i,s.scheduler.intervalSeconds),spec=structuredClone(s);
  assert.equal(s.runtime.taskSeconds,60);assert.equal(s.runtime.stopGraceSeconds,30);
  assert.equal(s.initial.maximumWorkers,2);assert.equal(s.initial.workerCount,1);assert.equal(s.initial.bounds.MaximumWorkers,2);
  assert.equal(s.maximumTicks,r.scenario.controllerTicks);
  assert.equal(s.initial.maximumStarts,8,'unexpected source start ceiling');
  const p=s.initial.telemetryPolicy;
  assert.deepEqual(Object.keys(p).sort(),['AlignmentToleranceMilliseconds','MaximumAgeMilliseconds','MinimumWindowMilliseconds']);
  for(const v of Object.values(p))assert(Number.isSafeInteger(v));
  assert((p.MinimumWindowMilliseconds as number)>=100&&(p.MinimumWindowMilliseconds as number)<=60000);
  assert((p.MaximumAgeMilliseconds as number)>=(p.MinimumWindowMilliseconds as number)&&(p.MaximumAgeMilliseconds as number)<=60000);
  assert((p.AlignmentToleranceMilliseconds as number)>=0&&(p.AlignmentToleranceMilliseconds as number)<=5000);
  spec.runtime.taskSeconds=120;spec.initial.maximumStarts=6;spec.maximumSamples=8;spec.progressIntervalMilliseconds=20000;
  spec.cost={evidenceHash:r.evidenceHash,...r.scenario.cost};
  spec.initial.bounds.ReservedOverheadPolicy={SchemaVersion:'14B.reserved-overhead-policy.1',FixedReservedMicroUsd:spec.cost.fixedMicroUsd,
    MaximumMicroUsd:spec.cost.maximumMicroUsd,EvidenceHash:spec.cost.evidenceHash};
  spec.initial.telemetryPolicy.MaximumAgeMilliseconds=Math.max(p.MaximumAgeMilliseconds as number,20000+s.scheduler.intervalSeconds*1000);
  assert((spec.initial.telemetryPolicy.MaximumAgeMilliseconds as number)<=60000);
  validateAdaptiveRuntime(spec.runtime);
  return {specification:spec,decisionHash:r.decisionHash,costEvidenceHash:r.evidenceHash,
    status:'LOCAL_DRAFT_NOT_RUN_AUTHORITY' as const,requiresRenewedInventory:true,
    financialPass:false,launchAuthorized:false};
}

/** Caller provides a separately pinned rate snapshot/window. Do not extend its
 * expiry or manufacture a fresh rate ID. The real admission allocator must
 * still validate dates, prices, volumes and the full reserve against this draft. */
export function approvedAdaptiveBudgetDraft(i:AdaptiveTimingDecisionInputs,s:AdaptiveScientificPreparation,
  windowStart:number,rates:AdaptiveAdmissionBudget['rates']):AdaptiveAdmissionBudget {
  const r=adoptApprovedAdaptiveTiming(i,s.scheduler.intervalSeconds);
  assert.equal(s.runtime.taskSeconds,120);assert.equal(s.runtime.stopGraceSeconds,30);
  assert.equal(s.initial.maximumStarts,6);assert.equal(s.maximumTicks,8);assert.equal(s.maximumSamples,8);
  assert.equal(s.progressIntervalMilliseconds,20000);assert.deepEqual(s.cost,{evidenceHash:r.evidenceHash,...r.scenario.cost});
  assert(Number.isSafeInteger(windowStart)&&windowStart>=0&&s.deadline>windowStart&&s.deadline<=windowStart+57600);
  const lambdas=Object.fromEntries(Object.entries(r.scenario.lambdaProfiles).map(([name,p])=>{
    const {microUsd:_,...allowance}=p;return[name,allowance];
  })) as AdaptiveAdmissionBudget['lambdas'];
  return {schemaVersion:'14B.adaptive-admission-budget.1',evidenceHash:r.evidenceHash,windowStart,deadline:s.deadline,rates:structuredClone(rates),
    lambdaGiBSecondMicroUsd:17,lambdaRequestMicroUsd:1,transitionMicroUsd:25,lambdas,maximumTransitions:3*s.maximumTicks+12,
    otherServices:structuredClone(r.scenario.otherServices)};
}

/** Final static release boundary for this opt-in envelope. Does not bless a
 * price snapshot, evidence freshness or service volumes. A later full review
 * may add conservative margin but cannot lower any adopted allowance or grow
 * the approved reserve. Never deploy120s hosts with an unnoticed8-start capsule. */
export function inspectApprovedAdaptiveLaunchTiming(e:AdaptiveLaunchEnvelope,i:AdaptiveTimingDecisionInputs){
  const s=e.specification,r=adoptApprovedAdaptiveTiming(i,s.scheduler.intervalSeconds),c=s.cost;
  assert.equal(e.configurationHash,r.decision.sourceConfigurationHash);
  assert.equal(s.runtime.taskSeconds,120);assert.equal(s.runtime.stopGraceSeconds,30);
  assert.deepEqual(e.profile.runtime,s.runtime);assert.equal(s.initial.maximumStarts,6);
  assert.equal(s.initial.maximumWorkers,2);assert.equal(s.initial.workerCount,1);assert.equal(s.initial.bounds.MaximumWorkers,2);
  assert.equal(s.maximumSamples,8);assert.equal(s.progressIntervalMilliseconds,20000);assert.equal(s.maximumTicks,8);
  assert.equal(c.maximumMicroUsd,167000);assert.equal(e.financial.parentReservedMicroUsd,832440);assert.equal(e.financial.maximumAdditionalMicroUsd,167000);
  for(const key of ['fixedMicroUsd','perTickMicroUsd','perStartMicroUsd'] as const)
    assert(Number.isSafeInteger(c[key])&&c[key]>=r.scenario.cost[key],'reduced timing cost allowance');
  assert(c.fixedMicroUsd+8*c.perTickMicroUsd+6*c.perStartMicroUsd<=c.maximumMicroUsd);
  assert(s.initial.bounds.ReservedOverheadPolicy);validateReservedOverheadPolicy(s.initial.bounds.ReservedOverheadPolicy,c);
  const age=s.initial.telemetryPolicy.MaximumAgeMilliseconds;
  assert(Number.isSafeInteger(age)&&(age as number)>=20000+s.scheduler.intervalSeconds*1000&&(age as number)<=60000);
  assert.equal(e.budget.evidenceHash,c.evidenceHash);assert.equal(e.budget.deadline,s.deadline);
  for(const name of Object.keys(r.scenario.otherServices) as (keyof typeof r.scenario.otherServices)[])
    assert(Number.isSafeInteger(e.budget.otherServices[name])&&e.budget.otherServices[name]>=r.scenario.otherServices[name]);
  for(const name of Object.keys(r.scenario.lambdaProfiles) as (keyof AdaptiveAdmissionBudget['lambdas'])[]){
    const actual=e.budget.lambdas[name],floor=r.scenario.lambdaProfiles[name];
    for(const key of ['calls','memoryMiB','timeoutSeconds','initializationSeconds'] as const)
      assert(Number.isSafeInteger(actual[key])&&actual[key]>=floor[key]);
  }
  assert.equal(e.budget.lambdas.controller.calls,8);assert(e.budget.maximumTransitions>=36);
  return {timingDecisionHash:r.decisionHash,staticTimingBindingVerified:true,financialEvidenceVerified:false,launchAuthorized:false};
}
