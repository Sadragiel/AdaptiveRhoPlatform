import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {upstreamFixture} from './fixtures/scientific-upstream.js';

const root=resolve(__dirname,'../..');
const read=(path:string)=>JSON.parse(readFileSync(resolve(root,path),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));

test('technical E2E cost accepts only the exact deployed adaptive-acceptance image pair',()=>{
 const packet=read('artifacts/pre-pilot/adaptive-upstream-activation-review-only-adoption-proposal-0a5b0709-5fee-4f83-90d1-d6840999ff70/packet.json');
 const candidate=read('artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json');
 const {binding}=upstreamFixture(),deadline=2_000_003_600,rateExpiry=2_000_007_200,
  rateId='aws-public-technical-e2e-rounded-upper',profile=packet.milestones.upstreamProfile;
 const launch={...binding.launch,campaignId:profile.campaignId,configurationHash:profile.configurationHash,
  controllerArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-controller:5',
  workflowArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-launch:5',
  plan:{...profile.plan,version:'SYNTHETIC-EXACT-VERSION'},deadline,rateExpiry,rateId,otherServicesMicroUsd:419000,
  observerPlan:{...binding.launch.observerPlan,rateId,rateValidUntil:rateExpiry,
   functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:4',
   workflowVersionArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-observer:4'}};
 const validator={...candidate.validator,functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:4',
  codeHash:profile.validator.codeHash,scopeHash:profile.scopeHash,rateId,rateValidUntil:rateExpiry,otherOverheadMicroUsd:719000,
  finalizer:{...candidate.validator.finalizer,functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-finalizer:5'}};
 const budget={envelope:packet.milestones.parentRegistration.envelope,
  rates:{...packet.milestones.parentRegistration.rates,id:rateId,validUntilEpochSeconds:rateExpiry},validator,launch,
  observerAvailableMicroUsd:160000,remainingServicesMicroUsd:559000};
 const cost=scientificRunCostV2(budget,2_000_000_000);
 assert.equal(cost.campaign,'v2-adaptive-acceptance-20260917');
 assert.equal(cost.reservedMicroUsd,832440);assert(cost.estimatedMicroUsd<=cost.reservedMicroUsd);
 const changed=structuredClone(budget);changed.envelope.stages.execution.imageDigest='sha256:'+'0'.repeat(64);
 assert.throws(()=>scientificRunCostV2(changed,2_000_000_000));
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:'v2-adaptive-acceptance-20260917',budget,
  reviewedCostEvidenceHash:contentHash(Buffer.from(JSON.stringify(cost))),reviewedDeploymentEvidenceHash:'sha256:'+'d'.repeat(64)};
 assert.equal(inspectScientificOperatorPlanV2(plan,2_000_000_000).budget.campaignReservedMicroUsd,832440);
 assert.throws(()=>inspectScientificOperatorPlanV2(plan,deadline-1799));
 const renewed=structuredClone(budget);
 renewed.launch.campaignId='v2-adaptive-e2e-20261009125600';
 renewed.launch.plan.key=`scientific-v2/launch-plans/${renewed.launch.campaignId}/${renewed.launch.plan.sha256.slice(7)}.json`;
 assert.equal(scientificRunCostV2(renewed,2_000_000_000).campaign,renewed.launch.campaignId);
 const secondRenewal=structuredClone(renewed);
 secondRenewal.launch.campaignId='v2-adaptive-e2e-20261011185603';
 secondRenewal.launch.plan.key=`scientific-v2/launch-plans/${secondRenewal.launch.campaignId}/${secondRenewal.launch.plan.sha256.slice(7)}.json`;
 assert.equal(scientificRunCostV2(secondRenewal,2_000_000_000).campaign,secondRenewal.launch.campaignId);
 const wrongImage=structuredClone(renewed);
 wrongImage.envelope.stages.generation.imageDigest='sha256:'+'0'.repeat(64);
 assert.throws(()=>scientificRunCostV2(wrongImage,2_000_000_000));
 const wrongCampaign=structuredClone(renewed);
 wrongCampaign.launch.campaignId='v2-unreviewed-campaign';
 assert.throws(()=>scientificRunCostV2(wrongCampaign,2_000_000_000));
});
