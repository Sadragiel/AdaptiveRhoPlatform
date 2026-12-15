/** Complete phase router for the 13-phase release. It performs read-only input
 * materialization only; authority, writes and financial readiness remain in
 * the group/phase ports. */
import assert from 'node:assert/strict';
import type {LiveMaterializationView,LivePhaseInputObserver} from './adaptive-release-group-materializer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import {observeAdaptiveRuntimeRelease,type AdaptiveRuntimeRenewalPins} from './adaptive-runtime-phase-observer.js';
import {observeScientificUpstreamRelease,type ScientificUpstreamReleasePins} from './scientific-upstream-phase-observer.js';
import {bindScientificUpstreamVersions,observeScientificUpstreamIamRelease} from './scientific-upstream-iam-phase-observer.js';
import {observeAdaptiveBindingRelease,type AdaptiveBindingPins} from './adaptive-binding-phase-observer.js';
import {observeAdaptiveExecutionCutoverRelease,type AdaptiveExecutionCutoverPins} from './adaptive-execution-cutover-phase-observer.js';
import {observeAdaptiveFinalCutoverRelease} from './adaptive-final-cutover-phase-observer.js';
import type {ScientificUpstreamBindingV2,ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {UpstreamReleaseInput} from './scientific-upstream-release-ports.js';
import {contentHash} from '../../lib/cloud-worker-contract.js';

export interface AdaptiveReleaseProductionPins {
  runtime:AdaptiveRuntimeRenewalPins;
  upstream:ScientificUpstreamReleasePins;
  /** The launch plan is published before phase one. Its real S3 VersionId is
   * deliberately resolved only when the first host phase that needs the
   * profile is materialized, so cold resume never invents or caches a future
   * version identifier. */
  resolveUpstreamProfile?:(view:LiveMaterializationView)=>Promise<ScientificUpstreamProfileV2>;
  upstreamIam:{original:any;originalHash:string;bindingTemplate:ScientificUpstreamBindingV2;planRaw:string};
  binding:AdaptiveBindingPins;
  /** Resolve the published, version-pinned capsule only after the controller
   * workflow's qualified version has been observed. It must be read-only; the
   * group beforePhase hook owns publication. */
  resolveLaunchBinding?:(view:LiveMaterializationView)=>Promise<AdaptiveBindingPins['launch']>;
  execution:Pick<AdaptiveExecutionCutoverPins,'configurationHash'|'month'|'legacyWatchdogPolicyHash'>;
  parentExecutionTimeoutSeconds:number;
}
export async function resolveAdaptiveReleaseLaunchBinding(view:LiveMaterializationView,pinned:AdaptiveBindingPins['launch'],
 resolver:AdaptiveReleaseProductionPins['resolveLaunchBinding'],requireHistoricalCompletion=false){
 if(requireHistoricalCompletion)assert(view.context.completed['launch-binding']??view.context.historicalCompleted['launch-binding'],
  'historical launch binding incomplete');
 const launch=resolver?await resolver(view):structuredClone(pinned);
 assert(launch&&typeof launch.reference==='string'&&typeof launch.capsuleRaw==='string','published launch capsule pins unavailable');
 assert.notEqual(launch.reference,'UNRESOLVED-BY-DESIGN');assert.notEqual(launch.capsuleRaw,'UNRESOLVED-BY-DESIGN');
 const reference=JSON.parse(launch.reference);assert.deepEqual(Object.keys(reference).sort(),['bytes','key','sha256','version']);
 assert.match(reference.key,/^adaptive-launch\/v2-[A-Za-z0-9._-]+\/[a-f0-9]{64}\.json$/);assert.equal(typeof reference.version,'string');
 assert(reference.version&&reference.version!=='null'&&reference.version!=='UNRESOLVED-BY-DESIGN','version-pinned launch capsule required');
 assert.match(reference.sha256,/^sha256:[a-f0-9]{64}$/);assert.equal(reference.bytes,Buffer.byteLength(launch.capsuleRaw));
 assert.equal(reference.sha256,contentHash(Buffer.from(launch.capsuleRaw)),'launch capsule reference/content mismatch');
 assert.equal(reference.key.split('/').at(-1),reference.sha256.slice(7)+'.json','launch capsule key/content mismatch');
 return structuredClone(launch);
}
export function createAdaptiveReleaseProductionObserver(raw:AdaptiveReleaseProductionPins,call:ReleaseAwsCall):LivePhaseInputObserver{
  const {resolveLaunchBinding,resolveUpstreamProfile,...plain}=raw,pins=structuredClone(plain) as Omit<AdaptiveReleaseProductionPins,'resolveLaunchBinding'|'resolveUpstreamProfile'>;assert.equal(typeof call,'function');
  return async(view:LiveMaterializationView)=>{
    const phase=view.context.phase;
    if(phase==='worker-image'||phase==='disabled-hosts')return observeAdaptiveRuntimeRelease(view,pins.runtime,call);
    if(['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows'].includes(phase)){
      const upstream=phase==='registered-upstream-hosts'&&resolveUpstreamProfile?{...pins.upstream,profile:await resolveUpstreamProfile(view)}:pins.upstream;
      return observeScientificUpstreamRelease(view,upstream,call);
    }
    if(phase==='upstream-iam'){
      const registered=view.predecessorInput('registered-upstream-hosts') as UpstreamReleaseInput;assert(registered.recipe.phase==='registered-upstream-hosts');
      const hosts=view.predecessor('registered-upstream-hosts').qualified,workflows=view.predecessor('upstream-workflows').qualified?.workflows;
      assert(hosts?.functions&&workflows);const profile=registered.recipe.profile,binding=bindScientificUpstreamVersions(profile,pins.upstreamIam.bindingTemplate,hosts,workflows);
      return observeScientificUpstreamIamRelease(view,{original:pins.upstreamIam.original,originalHash:pins.upstreamIam.originalHash,profile,binding,planRaw:pins.upstreamIam.planRaw},call);
    }
    if(phase==='controller-binding')return observeAdaptiveBindingRelease(view,pins.binding,call);
    if(phase==='launch-binding'){
      const launch=await resolveAdaptiveReleaseLaunchBinding(view,pins.binding.launch,resolveLaunchBinding);
      return observeAdaptiveBindingRelease(view,{...pins.binding,launch},call);
    }
    if(phase==='execution-cutover'){
      const launch=await resolveAdaptiveReleaseLaunchBinding(view,pins.binding.launch,resolveLaunchBinding,true);
      return observeAdaptiveExecutionCutoverRelease(view,{...pins.binding,...pins.execution,launch},call);
    }
    if(phase==='parent-cutover'||phase==='upstream-activation')return observeAdaptiveFinalCutoverRelease(view,pins.parentExecutionTimeoutSeconds,call);
    throw Error('unsupported release phase '+phase);
  };
}
