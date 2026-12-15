/** Exact read-only input construction for the scientific upstream IAM phase. */
import assert from 'node:assert/strict';
import type {ScientificUpstreamProfileV2,ScientificUpstreamBindingV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import {observeRetainedVersions,observeTaskDefinitions} from './adaptive-release-live-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import type {UpstreamIamReleaseInput} from './scientific-upstream-iam-release-ports.js';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';

export interface ScientificUpstreamIamPins {original:any;originalHash:string;profile:ScientificUpstreamProfileV2;binding:ScientificUpstreamBindingV2;planRaw:string}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export function bindScientificUpstreamVersions(profile:ScientificUpstreamProfileV2,template:ScientificUpstreamBindingV2,
  hosts:any,workflows:any):ScientificUpstreamBindingV2{
  const binding=structuredClone(template);binding.profileHash=releaseHash(profile);binding.launch.campaignId=profile.campaignId;
  binding.launch.configurationHash=profile.configurationHash;binding.launch.plan=structuredClone(profile.plan);
  binding.launch.controllerArn=hosts.functions.Controller.function.Configuration.FunctionArn;
  binding.launch.workflowArn=workflows.ScientificV2LaunchWorkflow.stateMachineArn;
  binding.launch.observerPlan.functionArn=hosts.functions.Observer.function.Configuration.FunctionArn;
  binding.launch.observerPlan.workflowVersionArn=workflows.ScientificV2ObserverWorkflow.stateMachineArn;
  binding.dispatcher.dispatcherArn=hosts.functions.Dispatcher.function.Configuration.FunctionArn;
  Object.assign(binding.dispatcher.observer,{campaignId:profile.campaignId,configurationHash:profile.configurationHash,scopeHash:profile.scopeHash,
    pin:structuredClone(profile.validator),completion:structuredClone(profile.completion),observerPlan:structuredClone(binding.launch.observerPlan)});
  return binding;
}
export async function observeScientificUpstreamIamRelease(view:LiveMaterializationView,pinsRaw:ScientificUpstreamIamPins,call:ReleaseAwsCall):Promise<UpstreamIamReleaseInput>{
  assert.equal(view.context.phase,'upstream-iam');const pins=structuredClone(pinsRaw),execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],
    control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'],account=pins.profile.account;
  const retainedIds=Object.entries<any>(execution.template.Resources).filter(([id,v])=>id.startsWith('ScientificV2')&&
    ['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(v.Type)).map(([id])=>id).sort(),
    taskIds=['generation','evaluation','training','selection'].map(s=>'ScientificV2'+title(s)+'Task'),
    retained=await observeRetainedVersions(execution.template,execution.inventory,retainedIds,call),tasks=await observeTaskDefinitions(execution.template,execution.inventory,taskIds,call);
  return {account,before:execution.template,other:control.template,beforeInventory:execution.inventory,otherInventory:control.inventory,
    original:pins.original,originalHash:pins.originalHash,profile:pins.profile,binding:pins.binding,planRaw:pins.planRaw,retained,tasks};
}
