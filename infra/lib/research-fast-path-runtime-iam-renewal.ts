/** Narrow active-baseline repair for the six paid-run runtime IAM documents.
 * This is a pure template projection: it grants no deployment or launch authority. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {assertResearchFastPathRuntimeIam} from './research-fast-path-runtime-iam.js';
import {scientificUpstreamPoliciesV2} from './scientific-upstream-policies-v2.js';
import {parseScientificUpstreamProfileV2,type ScientificUpstreamBindingV2,
 type ScientificUpstreamProfileV2} from './scientific-upstream-registry-v2.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
export const researchFastPathRuntimeIamLogicalIds=[
 'ScientificV2DispatcherRole','ScientificV2ObserverRole',
 'ScientificV2ObserverWorkflowRole','ScientificV2LaunchWorkflowRole',
 'ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB',
] as const;

function replaceInline(resources:any,id:string,name:string,document:any){
 const role=resources[id];assert.equal(role?.Type,'AWS::IAM::Role');
 const matches=role.Properties?.Policies?.filter((row:any)=>row.PolicyName===name);
 assert.equal(matches?.length,1,`missing exact inline policy ${id}/${name}`);
 assert.notDeepEqual(matches[0].PolicyDocument,document,`runtime IAM already renewed: ${id}/${name}`);
 matches[0].PolicyDocument=structuredClone(document);
}

export function planResearchFastPathRuntimeIamRenewal(input:{
 template:any;expectedTemplateHash:string;profile:ScientificUpstreamProfileV2;
 binding:ScientificUpstreamBindingV2;launchPlan:LaunchPlanV2;
}){
 assert.equal(hash(input.template),input.expectedTemplateHash,'runtime IAM baseline hash mismatch');
 const profile=parseScientificUpstreamProfileV2(JSON.stringify(input.profile),hash(input.profile));
 const resources=input.template?.Resources;assert(resources,'CloudFormation resources missing');
 for(const kind of ['Controller','Observer','Dispatcher']){
  const vars=resources[`ScientificV2${kind}Function`]?.Properties?.Environment?.Variables;
  assert.equal(vars?.SCIENTIFIC_UPSTREAM_PROFILE,JSON.stringify(profile),`${kind} profile bytes changed`);
  assert.equal(vars?.SCIENTIFIC_UPSTREAM_PROFILE_HASH,hash(profile),`${kind} profile hash changed`);
  assert.equal(resources[`ScientificV2${kind}Function`]?.Properties?.ReservedConcurrentExecutions,1,
   `${kind} must remain active`);
 }
 const expected=scientificUpstreamPoliciesV2(profile,input.binding,input.launchPlan),next=structuredClone(input.template),r=next.Resources;
 replaceInline(r,'ScientificV2DispatcherRole','ScopedScientificObservation',expected.dispatcher);
 replaceInline(r,'ScientificV2ObserverRole','ScopedScientificObservation',expected.observer);
 replaceInline(r,'ScientificV2ObserverWorkflowRole','InvokePinnedObserver',expected.observerWorkflow);
 replaceInline(r,'ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',expected.launchWorkflow);
 for(const [index,id] of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'].entries()){
  assert.equal(r[id]?.Type,'AWS::IAM::ManagedPolicy');
  assert.notDeepEqual(r[id].Properties?.PolicyDocument,expected.controllerParts[index],`runtime IAM already renewed: ${id}`);
  r[id].Properties.PolicyDocument=structuredClone(expected.controllerParts[index]);
 }
 const modified=[...researchFastPathRuntimeIamLogicalIds];
 for(const [id,value] of Object.entries(input.template.Resources))
  if(!modified.includes(id as any))assert.deepEqual(r[id],value,`unreviewed runtime IAM resource: ${id}`);
 assert.deepEqual(Object.keys(r).sort(),Object.keys(input.template.Resources).sort(),'runtime IAM resource inventory changed');
 for(const key of Object.keys(input.template))if(key!=='Resources')assert.deepEqual(next[key],input.template[key],`template field changed: ${key}`);
 assertResearchFastPathRuntimeIam(next,expected);
 return{template:next,beforeTemplateHash:input.expectedTemplateHash,afterTemplateHash:hash(next),
  added:[] as string[],modified,removed:[] as string[],expectedPolicies:expected,
  deployable:false as const,deploymentAuthorized:false as const,launchAuthorized:false as const};
}
