/** Read-only construction of the operational adaptive cutover input. */
import assert from 'node:assert/strict';
import type {AdaptiveExecutionCutoverInput} from '../../lib/adaptive-execution-cutover.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import {observeLatestFunctions,observeQualifiedFunction,observeQualifiedWorkflow,observeRetainedVersions,observeTaskDefinitions} from './adaptive-release-live-observer.js';
import {executionCutoverFunctionIds,type ExecutionCutoverReleaseInput} from './adaptive-execution-cutover-ports.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import type {AdaptiveBindingPins} from './adaptive-binding-phase-observer.js';
import type {BindingReleaseInput} from './adaptive-binding-release-ports.js';
import {adaptiveReleaseHosts} from '../../lib/adaptive-host-release-template.js';

export interface AdaptiveExecutionCutoverPins extends AdaptiveBindingPins {configurationHash:string;month:string;legacyWatchdogPolicyHash:string}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export function historicalExecutionCutoverControllerPlan(priorRaw:BindingReleaseInput,hosts:{profile:any;completionFunctionArn:string}){
  const prior=structuredClone(priorRaw),controllerPlan=structuredClone(prior.plan);
  assert.equal(prior.recipe.phase,'controller-binding','historical controller input has wrong phase');
  assert.deepEqual(controllerPlan.profile,hosts.profile,'historical controller profile/readback mismatch');
  assert.equal(controllerPlan.completionFunctionArn,hosts.completionFunctionArn,'historical controller completion binding mismatch');
  return controllerPlan;
}
export async function observeAdaptiveExecutionCutoverRelease(view:LiveMaterializationView,pinsRaw:AdaptiveExecutionCutoverPins,call:ReleaseAwsCall):Promise<ExecutionCutoverReleaseInput>{
  assert.equal(view.context.phase,'execution-cutover');const pins=structuredClone(pinsRaw),execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],
    control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'],hosts=view.predecessor('disabled-hosts').qualified?.hosts,
    launch=view.predecessor('launch-binding').qualified,controller=view.predecessor('controller-binding').qualified;
  assert(hosts?.profile&&hosts?.completionFunctionArn&&launch?.function&&controller?.workflow,'adaptive predecessor evidence incomplete');
  const prior=view.predecessorInput('controller-binding') as BindingReleaseInput;
  const controllerPlan=historicalExecutionCutoverControllerPlan(prior,hosts);
  const plan={...pins.controller,profile:hosts.profile,completionFunctionArn:hosts.completionFunctionArn},snapshots:any={};
  for(const role of adaptiveReleaseHosts){const ref='Adaptive'+title(role)+'Function',id=Object.entries<any>(execution.template.Resources).find(([logical,v])=>
      v.Type==='AWS::Lambda::Version'&&v.Properties.FunctionName?.Ref===ref&&(logical.includes('RuntimeVersion')||v.Properties.Description==='Paired budget-policy runtime; disabled pending reviewed cutover'))?.[0];
    assert(id,'adaptive host version absent: '+role);snapshots[role]=await observeQualifiedFunction(execution.template,execution.inventory,id,call);}
  const retainedIds=Object.entries<any>(execution.template.Resources).filter(([id,v])=>id.startsWith('Adaptive')&&
    ['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(v.Type)).map(([id])=>id).sort(),
    retained=await observeRetainedVersions(execution.template,execution.inventory,retainedIds,call),
    latest=await observeLatestFunctions(execution.template,execution.inventory,executionCutoverFunctionIds,call),
    worker=(await observeTaskDefinitions(execution.template,execution.inventory,['AdaptiveWorkerTask'],call)).AdaptiveWorkerTask,
    cutover:AdaptiveExecutionCutoverInput={plan,controllerPlan,snapshots,controllerWorkflowArn:controller.workflow.stateMachineArn,controllerWorkflow:controller.workflow,
      launchFunction:launch.function,launchConcurrency:launch.concurrency,launchReference:pins.launch.reference,capsuleRaw:pins.launch.capsuleRaw,
      configurationHash:pins.configurationHash,month:pins.month,legacyWatchdogPolicyHash:pins.legacyWatchdogPolicyHash};
  return {account:plan.profile.runtime.cluster.split(':')[4],before:execution.template,other:control.template,beforeInventory:execution.inventory,
    otherInventory:control.inventory,cutover,hostImage:pins.hostImage,timingDecision:pins.timingDecision,retained,latest,worker};
}
