/** Read-only construction of controller- and launch-binding inputs. Qualified
 * host/workflow identities come from completed predecessor evidence or current
 * immutable physical IDs, never arithmetic on version numbers. */
import assert from 'node:assert/strict';
import type {AdaptiveControllerDeployment} from '../../lib/adaptive-controller-deployment.js';
import type {AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import {adaptiveReleaseHosts} from '../../lib/adaptive-host-release-template.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import {observeQualifiedFunction,observeRetainedVersions} from './adaptive-release-live-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import type {ActiveBindingBaselineProof,BindingReleaseInput,BindingReleaseRecipe} from './adaptive-binding-release-ports.js';

export interface AdaptiveBindingPins {
  hostImage:string;
  controller:Omit<AdaptiveControllerDeployment,'profile'|'completionFunctionArn'>;
  launch:{reference:string;capsuleRaw:string};
  timingDecision:AdaptiveTimingDecisionInputs;
  activeBaseline?:ActiveBindingBaselineProof;
}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export async function observeAdaptiveBindingRelease(view:LiveMaterializationView,pinsRaw:AdaptiveBindingPins,call:ReleaseAwsCall):Promise<BindingReleaseInput>{
  const pins=structuredClone(pinsRaw),phase=view.context.phase;assert(['controller-binding','launch-binding'].includes(phase));
  const execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'],
    hosts=view.predecessor('disabled-hosts').qualified?.hosts;
  assert(hosts?.profile&&hosts?.completionFunctionArn,'disabled host readback incomplete');
  const plan:AdaptiveControllerDeployment={...pins.controller,profile:hosts.profile,completionFunctionArn:hosts.completionFunctionArn},
    hostVersionIds:Record<string,string>={},snapshots:any={};
  for(const role of adaptiveReleaseHosts){const ref='Adaptive'+title(role)+'Function',ids=Object.entries<any>(execution.template.Resources).filter(([,v])=>
      v.Type==='AWS::Lambda::Version'&&v.Properties.FunctionName?.Ref===ref),id=ids.find(([logical,v])=>logical.includes('RuntimeVersion')||v.Properties.Description==='Paired budget-policy runtime; disabled pending reviewed cutover')?.[0];
    assert(id,'configured adaptive host version missing: '+role);hostVersionIds[role]=id;snapshots[role]=await observeQualifiedFunction(execution.template,execution.inventory,id,call);}
  const retainedIds=Object.entries<any>(execution.template.Resources).filter(([id,v])=>id.startsWith('Adaptive')&&v.Type==='AWS::Lambda::Version').map(([id])=>id).sort(),
    retained=await observeRetainedVersions(execution.template,execution.inventory,retainedIds,call);
  let recipe:BindingReleaseRecipe={phase:'controller-binding'};
  let controllerPlan:AdaptiveControllerDeployment|undefined;
  if(phase==='launch-binding'){const predecessor=view.predecessor('controller-binding').qualified,workflow=predecessor?.workflow;
    const prior=view.predecessorInput('controller-binding') as BindingReleaseInput;
    assert(prior.recipe.phase==='controller-binding');controllerPlan=structuredClone(prior.plan);
    assert(workflow?.stateMachineArn,'controller workflow readback incomplete');recipe={phase:'launch-binding',workflow,reference:pins.launch.reference,capsuleRaw:pins.launch.capsuleRaw,
      ...(pins.activeBaseline?{activeBaseline:pins.activeBaseline}:{})};}
  return {account:plan.profile.runtime.cluster.split(':')[4],before:execution.template,other:control.template,beforeInventory:execution.inventory,
    otherInventory:control.inventory,plan,hostImage:pins.hostImage,snapshots,hostVersionIds,retained,recipe,timingDecision:pins.timingDecision,...(controllerPlan?{controllerPlan}:{})};
}
