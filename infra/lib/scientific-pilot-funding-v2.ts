import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {estimateCampaignV2,type CampaignEnvelopeV2} from './scientific-campaign-v2.js';
import type {RateSnapshot} from './execution-envelope.js';
import {priceLaunchAdmissionV2,type LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {allocateValidatorBudgetV2,type ValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {pilotRunCostV2} from './pilot-run-cost.js';
import {estimatePilotCommissioningCostV2,type PilotCommissioningCostInputV2} from './pilot-commissioning-cost-v2.js';
import type {ScientificOperatorPlanV2} from './scientific-operator-sequence-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';

export interface PilotFundingPinsV2 {
 controllerArn:string;
 launchWorkflowArn:string;
 observerArn:string;
 observerWorkflowArn:string;
 validatorArn:string;
 validatorImageDigest:string;
 validatorScopeHash:string;
 finalizerArn:string;
}

/** Offline funding composition. The quote covers the entire campaign, with
 * disjoint validator, observer, controller and shared remaining-service slots.
 * Actual qualified ARN, S3 and quote receipts must be independently read back. */
export function composePilotFundingV2(input:{
 launch:LaunchPlanV2;
 planVersionId:string;
 pins:PilotFundingPinsV2;
 commissioning:{input:PilotCommissioningCostInputV2;frozenQuote:unknown;profileHash:string};
 now:number;
 deadline:number;
 rateExpiry:number;
}):ScientificOperatorPlanV2['budget']{
 const {pins,commissioning,now,deadline,rateExpiry,planVersionId}=input;
 assert(typeof planVersionId==='string'&&planVersionId.length>0&&Buffer.byteLength(planVersionId)<=1024&&!/[\x00-\x1f\x7f]/.test(planVersionId));
 assert(!['null','PENDING','UNPUBLISHED'].includes(planVersionId),'resolved launch-plan S3 version required');
 const planBytes=Buffer.from(JSON.stringify(input.launch)),p=parseLaunchPlanV2(planBytes);
 assert.equal(p.pilotTiming?.version,'14B.pilot-timing.3');
 assert.equal(p.network.capacityProvider,'FARGATE');
 const q=commissioning.input,cost=estimatePilotCommissioningCostV2(q);
 assert(cost.arithmeticFits&&q.maximumMicroUsd===1_000_000,'exact pilot quote exceeds its approved per-run envelope');
 assert.equal(q.timing.configurationHash,p.configurationHash,'pilot quote has a different configuration');
 const rate:RateSnapshot={id:q.rateId,validUntilEpochSeconds:rateExpiry,
  cpuMicroUsdPerSecond:q.rates.cpuMicroUsdPerSecond,memoryMicroUsdPerGiBSecond:q.rates.memoryMicroUsdPerGiBSecond,
  ipv4MicroUsdPerSecond:q.rates.ipv4MicroUsdPerSecond};
 const envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',
  maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,
  pilotTiming:p.pilotTiming,overheadMicroUsd:1,maximumMicroUsd:q.maximumMicroUsd,
  stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{imageDigest:p.stages[stage].imageDigest,
   taskDeadlineSeconds:p.stages[stage].workerSeconds}])) as CampaignEnvelopeV2['stages']};
 const workerReserve=estimateCampaignV2(envelope,rate,now).reservedMicroUsd-1;
 envelope.overheadMicroUsd=cost.pilotReserveMicroUsd-workerReserve;
 assert(envelope.overheadMicroUsd>0,'pilot quote omits service overhead');
 const rateFields={rateId:q.rateId,rateValidUntil:rateExpiry,microUsdPerGiBSecond:q.rates.lambdaMicroUsdPerGiBSecond,
  microUsdPerRequest:q.rates.lambdaMicroUsdPerRequest};
 const observer:ObserverBudgetV2={functionArn:pins.observerArn,workflowVersionArn:pins.observerWorkflowArn,
  memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,...rateFields,microUsdPerTransition:q.rates.transitionMicroUsd};
 const validator:ValidatorBudgetV2={functionArn:pins.validatorArn,scopeHash:pins.validatorScopeHash,codeHash:pins.validatorImageDigest,
  memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,...rateFields,otherOverheadMicroUsd:1,
  finalizer:{functionArn:pins.finalizerArn,memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
   workerWindowSeconds:q.shortWorkerSeconds+60+envelope.stopGraceSeconds,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}};
 const allocatedValidator=allocateValidatorBudgetV2(validator,envelope.overheadMicroUsd,deadline).allocatedMicroUsd;
 validator.otherOverheadMicroUsd=envelope.overheadMicroUsd-allocatedValidator;
 const observerAvailableMicroUsd=allocateObserverBudgetV2(observer,validator.otherOverheadMicroUsd,deadline).reservedMicroUsd;
 const remainingServicesMicroUsd=validator.otherOverheadMicroUsd-observerAvailableMicroUsd;
 const manifest=contentHash(planBytes);
 const launch:LaunchAdmissionV2={campaignId:p.campaignId,configurationHash:p.configurationHash,controllerArn:pins.controllerArn,
  workflowArn:pins.launchWorkflowArn,plan:{key:`scientific-v2/launch-plans/${p.campaignId}/${manifest.slice(7)}.json`,
   version:planVersionId,sha256:manifest,bytes:planBytes.length},deadline,rateExpiry,
  rateId:q.rateId,microUsdPerGiBSecond:q.rates.lambdaMicroUsdPerGiBSecond,microUsdPerRequest:q.rates.lambdaMicroUsdPerRequest,
  microUsdPerTransition:q.rates.transitionMicroUsd,otherServicesMicroUsd:1,observerPlan:observer};
 launch.otherServicesMicroUsd=remainingServicesMicroUsd-priceLaunchAdmissionV2(launch).reservedMicroUsd;
 const budget={envelope,rates:rate,validator,launch,observerAvailableMicroUsd,remainingServicesMicroUsd};
 const reviewed=pilotRunCostV2(budget,q,commissioning.frozenQuote,commissioning.profileHash,now);
 assert.equal(reviewed.durableReservationMicroUsd,cost.pilotReserveMicroUsd,'mismatched pilot reservation');
 return budget;
}
