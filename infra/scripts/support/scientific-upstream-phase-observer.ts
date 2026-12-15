/** Read-only materialization of the five inert scientific-upstream phases.
 * Every qualified version is consumed from the predecessor's durable readback;
 * retained versions are re-read from the current physical inventory. */
import assert from 'node:assert/strict';
import type {ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {UpstreamScopeTargetV2,UpstreamZipReceiptV2} from '../../lib/scientific-upstream-deployment-v2.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import {observeRetainedVersions} from './adaptive-release-live-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import type {UpstreamReleaseInput,UpstreamReleaseRecipe} from './scientific-upstream-release-ports.js';

export interface ScientificUpstreamReleasePins {
  target:UpstreamScopeTargetV2;
  /** Validator/completion ARNs are replaced by actual predecessor readbacks. */
  profile:ScientificUpstreamProfileV2;
  codes:Record<'controller'|'observer'|'dispatcher',UpstreamZipReceiptV2>;
}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export async function observeScientificUpstreamRelease(view:LiveMaterializationView,pinsRaw:ScientificUpstreamReleasePins,call:ReleaseAwsCall):Promise<UpstreamReleaseInput>{
  const pins=structuredClone(pinsRaw),phase=view.context.phase,execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'],
    account=pins.target.account;assert.equal(pins.profile.account,account);assert(['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows'].includes(phase));
  let recipe:UpstreamReleaseRecipe,affected:string[];
  if(phase==='validator'){recipe={phase,target:pins.target};affected=['ScientificV2ValidatorFunction'];}
  else if(phase==='finalizer'){const v=view.predecessor('validator').qualified;
    recipe={phase,target:pins.target,validator:v.functions.Validator,validatorVersionId:v.versionIds.Validator};affected=['ScientificV2FinalizerFunction'];}
  else if(phase==='companion'){const f=view.predecessor('finalizer').qualified;
    recipe={phase,target:pins.target,finalizer:f.functions.Finalizer,finalizerVersionId:f.versionIds.Finalizer};affected=['ScientificV2FinalizerCompanion'];}
  else if(phase==='registered-upstream-hosts'){
    const v=view.predecessor('validator').qualified,f=view.predecessor('finalizer').qualified,c=view.predecessor('companion').qualified,profile=structuredClone(pins.profile);
    profile.validator={...profile.validator,functionArn:v.functions.Validator.function.Configuration.FunctionArn};
    profile.completion={...profile.completion,finalizerArn:f.functions.Finalizer.function.Configuration.FunctionArn,
      companionVersionArn:c.workflows.ScientificV2FinalizerCompanion.stateMachineArn};
    recipe={phase,profile,codes:pins.codes,validator:v.functions.Validator,validatorVersionId:v.versionIds.Validator,
      finalizer:f.functions.Finalizer,finalizerVersionId:f.versionIds.Finalizer,companion:c.workflows.ScientificV2FinalizerCompanion};
    affected=['ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction'];
  }else{
    const h=view.predecessor('registered-upstream-hosts').qualified,kinds=['controller','observer','dispatcher'] as const;
    recipe={phase:'upstream-workflows',observations:Object.fromEntries(kinds.map(k=>[k,h.functions[title(k)]])) as any,
      versionIds:Object.fromEntries(kinds.map(k=>[k,h.versionIds[title(k)]]))};affected=['ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'];
  }
  const retainedIds=Object.entries<any>(execution.template.Resources).filter(([,v])=>v.Type==='AWS::Lambda::Version'?affected.includes(v.Properties.FunctionName?.Ref):
    v.Type==='AWS::StepFunctions::StateMachineVersion'&&affected.includes(v.Properties.StateMachineArn?.Ref)).map(([id])=>id).sort(),
    retained=await observeRetainedVersions(execution.template,execution.inventory,retainedIds,call);
  return {account,before:execution.template,other:control.template,beforeInventory:execution.inventory,otherInventory:control.inventory,recipe,retained};
}
