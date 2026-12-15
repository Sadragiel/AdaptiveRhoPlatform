/** Pure, no-write construction of the insert-only routing row after active-parent. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {priceLaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {allocateObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {
  parseScientificUpstreamBindingV2, parseScientificUpstreamProfileV2,
  scientificUpstreamRegistryItemV2,
  type ScientificUpstreamBindingV2, type ScientificUpstreamProfileV2,
} from './scientific-upstream-registry-v2.js';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
export interface FastPathRoutingVersions {
  controller:string;observer:string;dispatcher:string;
  observerWorkflow:string;launchWorkflow:string;
}
export interface FastPathRoutingWindow {
  now:number;deadline:number;rateExpiry:number;rateId:string;
}

export function planResearchFastPathRouting(
  oldProfile:ScientificUpstreamProfileV2,oldBinding:ScientificUpstreamBindingV2,
  nextProfile:ScientificUpstreamProfileV2,versions:FastPathRoutingVersions,
  window:FastPathRoutingWindow,
  allowConfigurationRenewal=false,
) {
  parseScientificUpstreamProfileV2(JSON.stringify(oldProfile),hash(oldProfile));
  parseScientificUpstreamBindingV2(oldProfile,JSON.stringify(oldBinding));
  parseScientificUpstreamProfileV2(JSON.stringify(nextProfile),hash(nextProfile));
  assert.notEqual(nextProfile.campaignId,oldProfile.campaignId);
  if(allowConfigurationRenewal) assert.notEqual(nextProfile.configurationHash,oldProfile.configurationHash);
  else assert.equal(nextProfile.configurationHash,oldProfile.configurationHash);
  assert.equal(nextProfile.account,oldProfile.account);
  assert(Number.isSafeInteger(window.now)&&Number.isSafeInteger(window.deadline)
    &&window.deadline>window.now&&window.deadline<=window.now+57600);
  assert(Number.isSafeInteger(window.rateExpiry)&&window.rateExpiry>=window.deadline
    &&window.rateExpiry<=window.deadline+3600);
  assert.match(window.rateId,/^[A-Za-z0-9._-]{1,128}$/);
  const account=nextProfile.account,lambda=(name:string)=>
    new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${name}:[1-9][0-9]*$`),
    workflow=(name:string)=>new RegExp(`^arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${name}:[1-9][0-9]*$`);
  assert.match(versions.controller,lambda('controller'));
  assert.match(versions.observer,lambda('observer'));
  assert.match(versions.dispatcher,lambda('dispatcher'));
  assert.match(versions.observerWorkflow,workflow('observer'));
  assert.match(versions.launchWorkflow,workflow('launch'));
  const next=structuredClone(oldBinding);
  next.profileHash=hash(nextProfile);
  next.launch.campaignId=nextProfile.campaignId;
  next.launch.configurationHash=nextProfile.configurationHash;
  next.launch.plan=structuredClone(nextProfile.plan);
  next.launch.controllerArn=versions.controller;
  next.launch.workflowArn=versions.launchWorkflow;
  next.launch.deadline=window.deadline;
  next.launch.rateId=window.rateId;
  next.launch.rateExpiry=window.rateExpiry;
  next.launch.otherServicesMicroUsd=419000;
  next.launch.observerPlan.functionArn=versions.observer;
  next.launch.observerPlan.workflowVersionArn=versions.observerWorkflow;
  next.launch.observerPlan.rateId=window.rateId;
  next.launch.observerPlan.rateValidUntil=window.rateExpiry;
  next.dispatcher.dispatcherArn=versions.dispatcher;
  next.dispatcher.observer.account=account;
  next.dispatcher.observer.campaignId=nextProfile.campaignId;
  next.dispatcher.observer.configurationHash=nextProfile.configurationHash;
  next.dispatcher.observer.scopeHash=nextProfile.scopeHash;
  next.dispatcher.observer.pin=structuredClone(nextProfile.validator);
  next.dispatcher.observer.completion=structuredClone(nextProfile.completion);
  next.dispatcher.observer.observerPlan=structuredClone(next.launch.observerPlan);
  next.dispatcher.observer.availableMicroUsd=160000;
  assert(!JSON.stringify(next).includes(oldProfile.campaignId),'historical campaign leaked into new routing');
  allocateObserverBudgetV2(next.launch.observerPlan,160000,window.deadline);
  priceLaunchAdmissionV2(next.launch);
  const item=scientificUpstreamRegistryItemV2(nextProfile,next);
  return {profile:structuredClone(nextProfile),binding:next,item};
}
