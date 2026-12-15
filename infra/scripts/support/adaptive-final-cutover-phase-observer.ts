/** Read-only materialization of parent cutover and upstream activation. The
 * activation phase reuses the exact frozen parent baseline/input, so restart
 * never tries to reverse-engineer it from the already-cut-over ControlPlane. */
import assert from 'node:assert/strict';
import {scientificUpstreamRegistryItemV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {AdaptiveParentCutover} from '../../lib/adaptive-parent-cutover.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import {observeQualifiedFunction,observeRetainedVersions,observeTaskDefinitions} from './adaptive-release-live-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import type {FinalCutoverInput} from './adaptive-final-cutover-ports.js';
import type {UpstreamReleaseInput} from './scientific-upstream-release-ports.js';
import type {UpstreamIamReleaseInput} from './scientific-upstream-iam-release-ports.js';
import type {BindingReleaseInput} from './adaptive-binding-release-ports.js';

const kinds=['Validator','Finalizer','Controller','Observer','Dispatcher'] as const,title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export async function observeAdaptiveFinalCutoverRelease(view:LiveMaterializationView,executionTimeoutSeconds:number,call:ReleaseAwsCall):Promise<FinalCutoverInput>{
  const phase=view.context.phase;assert(['parent-cutover','upstream-activation'].includes(phase));assert(Number.isSafeInteger(executionTimeoutSeconds)&&executionTimeoutSeconds>=60&&executionTimeoutSeconds<=3600);
  const registered=view.predecessorInput('registered-upstream-hosts') as UpstreamReleaseInput,upstreamIam=view.predecessorInput('upstream-iam') as UpstreamIamReleaseInput,
    launch=view.predecessor('launch-binding').qualified,hosts=view.predecessor('disabled-hosts').qualified?.hosts;
  assert(registered.recipe.phase==='registered-upstream-hosts');const profile=registered.recipe.profile,binding=upstreamIam.binding,planRaw=upstreamIam.planRaw,
    row=scientificUpstreamRegistryItemV2(profile,binding),execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'];
  assert(launch?.function?.Configuration?.FunctionArn&&hosts?.completionFunctionArn,'adaptive launch/completion readback incomplete');
  const expected={Validator:profile.validator.functionArn,Finalizer:profile.completion.finalizerArn,Controller:binding.launch.controllerArn,
    Observer:binding.launch.observerPlan.functionArn,Dispatcher:binding.dispatcher.dispatcherArn},observations:any={};
  for(const kind of kinds){const id=Object.keys(execution.inventory).find(k=>execution.inventory[k].physicalId===expected[kind]);assert(id,'qualified upstream version absent: '+kind);
    observations[kind]=await observeQualifiedFunction(execution.template,execution.inventory,id,call);}
  const retainedIds=Object.entries<any>(execution.template.Resources).filter(([id,v])=>id.startsWith('ScientificV2')&&
    ['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(v.Type)).map(([id])=>id).sort(),
    taskIds=['generation','evaluation','training','selection'].map(s=>'ScientificV2'+title(s)+'Task'),
    retained=await observeRetainedVersions(execution.template,execution.inventory,retainedIds,call),tasks=await observeTaskDefinitions(execution.template,execution.inventory,taskIds,call),
    parent:AdaptiveParentCutover={parentCampaign:profile.campaignId,configurationHash:profile.configurationHash,dispatcherFunction:observations.Dispatcher.function,
      launchArn:launch.function.Configuration.FunctionArn,completionGateArn:hosts.completionFunctionArn,executionTimeoutSeconds,upstreamRegistryRow:row};
  let parentBaseline=control.template,parentBaselineHash=control.templateHash;
  if(phase==='upstream-activation'){const prior=view.predecessorInput('parent-cutover') as FinalCutoverInput;parentBaseline=prior.parentBaseline;parentBaselineHash=prior.parentBaselineHash;assert.deepEqual(prior.parent,parent);}
  const isParent=phase==='parent-cutover';
  return {account:profile.account,phase:phase as 'parent-cutover'|'upstream-activation',before:isParent?control.template:execution.template,other:isParent?execution.template:control.template,
    beforeInventory:isParent?control.inventory:execution.inventory,otherInventory:isParent?execution.inventory:control.inventory,
    profile,row,planRaw,observations,retained,tasks,parent,parentBaseline,parentBaselineHash};
}
