/** Concrete phase adapters for the FIRST TWO inert release phases. Later
 * cutover/activation phases are intentionally not accepted by this factory. */
import assert from 'node:assert/strict';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {patchAdaptiveWorkerImage,patchAdaptiveRuntimeHosts,inspectAdaptiveWorkerRenewal,inspectAdaptiveRuntimeWorkflowDefinitions,adaptiveRuntimeDetailedWorkflowArtifacts,reviewAdaptiveRuntimeRenewal} from '../../lib/adaptive-runtime-renewal.js';
import {adaptiveReleaseHosts,inspectAdaptiveConfiguredHosts} from '../../lib/adaptive-host-release-template.js';
import type {AdaptiveRegistryDeploymentProfile} from '../../lib/adaptive-registered-hosts.js';
import type {AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import {createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseCfnDependencies} from './adaptive-release-cfn-transport.js';

export interface RuntimeReleaseInput {
  account:string; before:any; other:any; beforeInventory:ReleaseInventory; otherInventory:ReleaseInventory;
  beforeTask:any; oldWorkerImage:string; newWorkerImage:string;
}
export type HostReleaseInput = RuntimeReleaseInput & {
  oldProfile:AdaptiveRegistryDeploymentProfile; newProfile:AdaptiveRegistryDeploymentProfile;
  oldHostImage:string; newHostImage:string;
  observedWorker:ReturnType<typeof inspectAdaptiveWorkerRenewal>;
  timingDecision?:AdaptiveTimingDecisionInputs;
};
type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>;
/** JSON.stringify(Uint8Array) deliberately produces an index-keyed object.
 * The frozen input hash is over that canonical JSON representation, so cold
 * resume must revive a temporary byte view without mutating/re-hashing the
 * durable input. Reject gaps, aliases, properties and non-byte values. */
function reviveDurableBytes(raw:unknown,label:string){
 if(raw instanceof Uint8Array)return new Uint8Array(raw);
 assert(raw&&typeof raw==='object'&&!Array.isArray(raw),label+' durable bytes');
 assert.equal(Object.getPrototypeOf(raw),Object.prototype,label+' durable byte prototype');
 const values=raw as Record<string,unknown>,keys=Object.keys(values);assert(keys.length>0&&keys.length<=262144,label+' durable byte length');
 const out=new Uint8Array(keys.length);
 for(let i=0;i<keys.length;i++){assert.equal(keys[i],String(i),label+' durable byte sequence');const value=values[keys[i]];
  assert(Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=255,label+' durable byte value');out[i]=Number(value);}
 return out;
}
export function reviveAdaptiveTimingDecision(raw:unknown):AdaptiveTimingDecisionInputs{
 assert(raw&&typeof raw==='object'&&!Array.isArray(raw));const value=raw as Record<string,unknown>;
 assert.deepEqual(Object.keys(value).sort(),['decision','operating','prior']);
 return {decision:reviveDurableBytes(value.decision,'decision'),prior:reviveDurableBytes(value.prior,'prior'),operating:reviveDurableBytes(value.operating,'operating')};
}
/** This value is deterministic and can be pinned in the group's approved plan.
 * Construct after the predecessor's ACTUAL readback, never guess revision+1. */
export function composeRuntimeRelease(phase:'worker-image'|'disabled-hosts',raw:RuntimeReleaseInput|HostReleaseInput){
  const input=structuredClone(raw),baselineHash=releaseHash(input.before);
  assert.equal(input.beforeTask.taskDefinition.taskDefinitionArn,
    phase==='worker-image'?input.beforeInventory.AdaptiveWorkerTask.physicalId:(input as HostReleaseInput).oldProfile.runtime.taskDefinition);
  const r=phase==='worker-image'?patchAdaptiveWorkerImage(input.before,baselineHash,input.account,input.oldWorkerImage,input.newWorkerImage):
    (()=>{const x=input as HostReleaseInput;return patchAdaptiveRuntimeHosts(x.before,baselineHash,x.oldProfile,x.newProfile,
      x.oldHostImage,x.newHostImage,x.observedWorker,x.timingDecision?reviveAdaptiveTimingDecision(x.timingDecision):undefined);})();
  const effects={modified:r.modified,added:r.added,removed:r.removed};
  return {input,phase:r,effects,inputHash:releaseHash(input),reviewedEffectsHash:releaseHash(effects)};
}
export function createAdaptiveRuntimeReleasePorts(plan:ReleaseTransactionPlan,raw:RuntimeReleaseInput|HostReleaseInput,d:Dependencies){
  assert(plan.phase==='worker-image'||plan.phase==='disabled-hosts','runtime adapter cannot perform cutover/activation');
  const {input,phase,effects,inputHash}=composeRuntimeRelease(plan.phase,raw);
  let verifiedUnchangedWorkflows:string[]=[];
  assert.equal(plan.inputHash,inputHash);
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:phase.template,
    beforeInventory:input.beforeInventory,otherInventory:input.otherInventory,input,effects},{...d,
    review:(standard,detailed,template)=>{reviewAdaptiveRuntimeRenewal(standard,detailed,template,phase,verifiedUnchangedWorkflows);},
    async inspectResources(inventory,call){
      // Template settings alone do not prove that no out-of-band activation
      // happened. Verify live guards BEFORE publication/creation/execution too.
      for(const role of adaptiveReleaseHosts){const name='adaptive-rho-dev-adaptive-'+role,
        concurrency=await call('lambda:get-function-concurrency',{FunctionName:name});assert.equal(concurrency.ReservedConcurrentExecutions,0);}
      const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
      assert.equal(alias.FunctionVersion,inventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1));
      assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
      const actual=await call('ecs:describe-task-definition',{taskDefinition:inventory.AdaptiveWorkerTask.physicalId,include:['TAGS']});
      if(plan.phase==='worker-image'){assert.deepEqual(actual,input.beforeTask);assert.equal(actual.taskDefinition.status,'ACTIVE');}
      else assert.deepEqual(inspectAdaptiveWorkerRenewal(input.account,input.oldWorkerImage,input.newWorkerImage,input.beforeTask,actual),
        (input as HostReleaseInput).observedWorker);
      // CloudFormation may emit opaque Definition signatures in the detailed
      // view for either runtime phase. Accept them only after exact live ASL
      // equality against the unchanged full template.
      const snapshots:Record<string,any>={};for(const id of adaptiveRuntimeDetailedWorkflowArtifacts)snapshots[id]=await call('stepfunctions:describe-state-machine',{stateMachineArn:inventory[id].physicalId});
      const evidence=inspectAdaptiveRuntimeWorkflowDefinitions(input.account,input.before,phase.template,inventory,snapshots);
      verifiedUnchangedWorkflows=evidence.verifiedIds;d.save(plan.phase+'-workflow-definition-equivalence',evidence);
    },
    async readback(inventory,call){
      const old=await call('ecs:describe-task-definition',{taskDefinition:input.beforeTask.taskDefinition.taskDefinitionArn,include:['TAGS']});
      assert.deepEqual(old,input.beforeTask,'retained old worker definition drift');
      const current=await call('ecs:describe-task-definition',{taskDefinition:inventory.AdaptiveWorkerTask.physicalId,include:['TAGS']});
      const worker=inspectAdaptiveWorkerRenewal(input.account,input.oldWorkerImage,input.newWorkerImage,old,current);
      // Versions are immutable, but their retained physical resources must still
      // exist. The full response is evidence; presigned download URLs are scrubbed.
      const retained:Record<string,unknown>={oldWorker:old};
      for(const [id,r] of Object.entries(input.beforeInventory))if(id.startsWith('Adaptive')&&r.type==='AWS::Lambda::Version'){
        const v=await call('lambda:get-function',{FunctionName:r.physicalId}),cfg=v.Configuration;
        assert.equal(cfg?.FunctionArn,r.physicalId);assert.match(cfg.Version,/^[1-9][0-9]*$/);assert.equal(cfg.State,'Active');
        retained[id]={Configuration:cfg,Code:{ResolvedImageUri:v.Code?.ResolvedImageUri}};
      }
      // The inert gateway alias must not move as a side effect of publishing.
      const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
      const foundation=input.beforeInventory.AdaptiveGatewayFoundationVersion.physicalId;
      assert.equal(alias.AliasArn,`arn:aws:lambda:us-east-1:${input.account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`);
      assert.equal(alias.FunctionVersion,foundation.split(':').at(-1));assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
      retained.alias=alias;
      const concurrency:Record<string,any>={};
      for(const role of adaptiveReleaseHosts){concurrency[role]=await call('lambda:get-function-concurrency',{FunctionName:'adaptive-rho-dev-adaptive-'+role});
        assert.equal(concurrency[role].ReservedConcurrentExecutions,0);}
      if(plan.phase==='worker-image')return {qualified:{worker,concurrency},retained};
      const x=input as HostReleaseInput,ids=(phase as ReturnType<typeof patchAdaptiveRuntimeHosts>).versionIds,snapshots:any={};
      // Conditional dependency analysis is acceptable at review time, but the
      // frozen profile still binds the predecessor's observed task and URL.
      // If CloudFormation actually replaces either identity, fail closed after
      // retention rather than silently inventing a new runtime profile.
      assert.equal(inventory.AdaptiveGatewayUrl.physicalId,input.beforeInventory.AdaptiveGatewayUrl.physicalId,'dependent gateway URL identity changed');
      assert.equal(inventory.AdaptiveWorkerTask.physicalId,x.observedWorker.taskDefinition,'dependent worker task identity changed');
      assert.deepEqual(worker,x.observedWorker);
      for(const role of adaptiveReleaseHosts){const arn=inventory[ids[role]].physicalId;
        assert.match(arn,new RegExp(`^arn:aws:lambda:us-east-1:${x.account}:function:adaptive-rho-dev-adaptive-${role}:[1-9][0-9]*$`));
        const fn=await call('lambda:get-function',{FunctionName:arn});assert.equal(fn.Configuration.FunctionArn,arn);
        const latest=await call('lambda:get-function',{FunctionName:'adaptive-rho-dev-adaptive-'+role});
        const stem='Adaptive'+role[0].toUpperCase()+role.slice(1);
        assert.equal(fn.Configuration.Description,phase.template.Resources[ids[role]].Properties.Description);
        assert.equal(latest.Configuration.Description,phase.template.Resources[stem+'Function'].Properties.Description??'');
        const normalize=(v:any)=>{const n=structuredClone(v.Configuration);for(const key of ['FunctionArn','Version','RevisionId','LastModified','Description'])delete n[key];return n;};
        assert.deepEqual(normalize(latest),normalize(fn),'latest/qualified host configuration drift');
        assert.equal(latest.Code?.ResolvedImageUri,fn.Code?.ResolvedImageUri);
        snapshots[role]={function:fn,concurrency:concurrency[role]};
      }
      const hosts=inspectAdaptiveConfiguredHosts(x.newProfile,x.newHostImage,snapshots);
      return {qualified:{worker,hosts},retained};
    },
  });
}
