/** All thirteen adapters through one explicit dispatch table. This module does
 * not materialize live inputs, approve a group, publish routing, or run AWS. */
import assert from 'node:assert/strict';
import {releaseHash,type ReleasePhase,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {composeRuntimeRelease,createAdaptiveRuntimeReleasePorts,type RuntimeReleaseInput,type HostReleaseInput} from './adaptive-runtime-release-ports.js';
import {composeScientificUpstreamRelease,createScientificUpstreamReleasePorts,type UpstreamReleaseInput} from './scientific-upstream-release-ports.js';
import {composeUpstreamIamRelease,createUpstreamIamReleasePorts,type UpstreamIamReleaseInput} from './scientific-upstream-iam-release-ports.js';
import {composeAdaptiveBindingRelease,createAdaptiveBindingReleasePorts,type BindingReleaseInput} from './adaptive-binding-release-ports.js';
import {composeAdaptiveExecutionCutoverRelease,createAdaptiveExecutionCutoverPorts,type ExecutionCutoverReleaseInput,type ExecutionCutoverDependencies} from './adaptive-execution-cutover-ports.js';
import {composeFinalCutoverRelease,createFinalCutoverPorts,type FinalCutoverInput,type FinalCutoverDependencies} from './adaptive-final-cutover-ports.js';
import type {ReleaseCfnDependencies} from './adaptive-release-cfn-transport.js';
export type ReleasePhaseInput=RuntimeReleaseInput|HostReleaseInput|UpstreamReleaseInput|UpstreamIamReleaseInput|BindingReleaseInput|ExecutionCutoverReleaseInput|FinalCutoverInput;
type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>&{executionReadiness?:ExecutionCutoverDependencies['readiness'];finalReadiness?:FinalCutoverDependencies['readiness']};
export function composeAdaptiveReleasePhase(phase:ReleasePhase,input:ReleasePhaseInput){
  let c:any;
  switch(phase){
    case 'worker-image':case 'disabled-hosts':c=composeRuntimeRelease(phase,input as RuntimeReleaseInput|HostReleaseInput);c.projection=c.phase;break;
    case 'validator':case 'finalizer':case 'companion':case 'registered-upstream-hosts':case 'upstream-workflows':assert.equal((input as UpstreamReleaseInput).recipe.phase,phase);c=composeScientificUpstreamRelease(input as UpstreamReleaseInput);break;
    case 'upstream-iam':c=composeUpstreamIamRelease(input as UpstreamIamReleaseInput);break;
    case 'controller-binding':case 'launch-binding':assert.equal((input as BindingReleaseInput).recipe.phase,phase);c=composeAdaptiveBindingRelease(input as BindingReleaseInput);break;
    case 'execution-cutover':c=composeAdaptiveExecutionCutoverRelease(input as ExecutionCutoverReleaseInput);break;
    case 'parent-cutover':case 'upstream-activation':assert.equal((input as FinalCutoverInput).phase,phase);c=composeFinalCutoverRelease(input as FinalCutoverInput);break;
    default:{const neverPhase:never=phase;throw Error('unknown phase '+neverPhase);}
  }
  return {input:c.input,template:c.projection.template,effects:c.effects,inputHash:c.inputHash,templateHash:releaseHash(c.projection.template),
    baselineHash:releaseHash(c.input.before),otherStackHash:releaseHash(c.input.other),reviewedEffectsHash:releaseHash(c.effects)};
}
export function createAdaptiveReleasePhasePorts(plan:ReleaseTransactionPlan,input:ReleasePhaseInput,d:Dependencies){
  const c=composeAdaptiveReleasePhase(plan.phase,input);for(const key of ['inputHash','templateHash','baselineHash','otherStackHash','reviewedEffectsHash'] as const)assert.equal(plan[key],c[key]);
  switch(plan.phase){
    case 'worker-image':case 'disabled-hosts':return createAdaptiveRuntimeReleasePorts(plan,input as RuntimeReleaseInput|HostReleaseInput,d);
    case 'validator':case 'finalizer':case 'companion':case 'registered-upstream-hosts':case 'upstream-workflows':return createScientificUpstreamReleasePorts(plan,input as UpstreamReleaseInput,d);
    case 'upstream-iam':return createUpstreamIamReleasePorts(plan,input as UpstreamIamReleaseInput,d);
    case 'controller-binding':case 'launch-binding':return createAdaptiveBindingReleasePorts(plan,input as BindingReleaseInput,d);
    case 'execution-cutover':assert(d.executionReadiness);return createAdaptiveExecutionCutoverPorts(plan,input as ExecutionCutoverReleaseInput,{...d,readiness:d.executionReadiness});
    case 'parent-cutover':case 'upstream-activation':assert(d.finalReadiness);return createFinalCutoverPorts(plan,input as FinalCutoverInput,{...d,readiness:d.finalReadiness});
    default:{const phase:never=plan.phase;throw Error('unknown phase '+phase);}
  }
}
