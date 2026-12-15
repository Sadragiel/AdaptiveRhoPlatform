/** Live, read-only input construction for the first two release phases. The
 * worker revision comes from ECS readback; the host profile is derived from the
 * currently installed disabled profile plus frozen published package pins. */
import assert from 'node:assert/strict';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';
import {parseAdaptiveRegistryDeployment,type AdaptiveRegistryDeploymentProfile} from '../../lib/adaptive-registered-hosts.js';
import {adaptiveReleaseHosts} from '../../lib/adaptive-host-release-template.js';
import type {AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import type {LiveMaterializationView} from './adaptive-release-group-materializer.js';
import type {RuntimeReleaseInput,HostReleaseInput} from './adaptive-runtime-release-ports.js';

export interface AdaptiveRuntimeRenewalPins {
  newWorkerImage:string;newHostImage:string;codeRevision:string;
  workerPackageHash:string;workerRuntimeHash:string;workerDllSha256:string;
  hostPackageHash:string;hostCodeHash:string;hostRuntimeManifestHash:string;
  timingDecision:AdaptiveTimingDecisionInputs;
}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1),digest=(v:string)=>assert.match(v,/^sha256:[a-f0-9]{64}$/);
function imageDigest(uri:string,account:string){const m=new RegExp(`^${account}\\.dkr\\.ecr\\.us-east-1\\.amazonaws\\.com/adaptive-rho-dev-workers@(sha256:[a-f0-9]{64})$`).exec(uri);assert(m);return m[1];}
function oldDeployment(template:any,account:string){const profiles:AdaptiveRegistryDeploymentProfile[]=[],images:string[]=[];
  for(const role of adaptiveReleaseHosts){const p=template.Resources['Adaptive'+title(role)+'Function']?.Properties;assert(p);
    images.push(imageDigest(p.Code?.ImageUri,account));const variables=p.Environment?.Variables,key=role==='completion'?'ADAPTIVE_RHO_COMPLETION_PROFILE':'ADAPTIVE_RHO_REGISTRY_PROFILE';
    if(role!=='completion'){const raw=variables?.[key],pin=variables?.[key+'_HASH'];assert.equal(typeof raw,'string');profiles.push(parseAdaptiveRegistryDeployment(raw,pin) as AdaptiveRegistryDeploymentProfile);}}
  for(const profile of profiles.slice(1))assert.deepEqual(profile,profiles[0],'installed adaptive host profiles differ');
  for(const image of images.slice(1))assert.equal(image,images[0],'installed adaptive host images differ');
  return {profile:profiles[0],hostImage:images[0]};
}
function validatePins(p:AdaptiveRuntimeRenewalPins){for(const value of [p.newWorkerImage,p.newHostImage,p.workerPackageHash,p.workerRuntimeHash,p.workerDllSha256,
  p.hostPackageHash,p.hostCodeHash,p.hostRuntimeManifestHash])digest(value);assert.match(p.codeRevision,/^[a-f0-9]{40}$/);return structuredClone(p);}

export async function observeAdaptiveRuntimeRelease(view:LiveMaterializationView,pinsRaw:AdaptiveRuntimeRenewalPins,
  call:(operation:string,input:Record<string,unknown>)=>Promise<any>):Promise<RuntimeReleaseInput|HostReleaseInput>{
  const pins=validatePins(pinsRaw),phase=view.context.phase,execution=view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],control=view.baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'],
    account=String(execution.inventory.AdaptiveWorkerTask.physicalId).split(':')[4];assert.match(account,/^\d{12}$/);
  assert(['worker-image','disabled-hosts'].includes(phase));
  if(phase==='worker-image'){
    const beforeTask=await call('ecs:describe-task-definition',{taskDefinition:execution.inventory.AdaptiveWorkerTask.physicalId,include:['TAGS']});
    assert.equal(beforeTask.taskDefinition?.taskDefinitionArn,execution.inventory.AdaptiveWorkerTask.physicalId);assert.equal(beforeTask.taskDefinition?.status,'ACTIVE');
    const oldWorkerImage=imageDigest(beforeTask.taskDefinition.containerDefinitions?.[0]?.image,account);assert.notEqual(oldWorkerImage,pins.newWorkerImage);
    return {account,before:execution.template,other:control.template,beforeInventory:execution.inventory,otherInventory:control.inventory,beforeTask,
      oldWorkerImage,newWorkerImage:pins.newWorkerImage};
  }
  const predecessor=view.predecessor('worker-image'),oldTask=predecessor.retained?.oldWorker,observedWorker=predecessor.qualified?.worker;
  assert(oldTask?.taskDefinition&&observedWorker?.taskDefinition,'worker-image predecessor evidence incomplete');
  const {profile:oldProfile,hostImage:oldHostImage}=oldDeployment(execution.template,account),newProfile=structuredClone(oldProfile);
  newProfile.runtime={...newProfile.runtime,taskDefinition:observedWorker.taskDefinition,imageDigest:pins.newWorkerImage,codeRevision:pins.codeRevision,
    workerDllSha256:pins.workerDllSha256,taskSeconds:120};
  const inventory={schemaVersion:'14B.adaptive-build-inventory.2',priorRuntimeInventoryHash:oldProfile.runtimeInventoryHash,
    hostPlatformDigest:pins.newHostImage,hostPackageHash:pins.hostPackageHash,hostCodeHash:pins.hostCodeHash,hostRuntimeManifestHash:pins.hostRuntimeManifestHash,
    workerPlatformDigest:pins.newWorkerImage,workerPackageHash:pins.workerPackageHash,workerRuntimeHash:pins.workerRuntimeHash,runtime:newProfile.runtime,
    taskTemplateHash:releaseHash(execution.template.Resources.AdaptiveWorkerTask),validatorSourceHash:oldProfile.validatorSourceHash};
  newProfile.runtimeInventoryHash=releaseHash(inventory);
  return {account,before:execution.template,other:control.template,beforeInventory:execution.inventory,otherInventory:control.inventory,beforeTask:oldTask,
    oldWorkerImage:oldProfile.runtime.imageDigest,newWorkerImage:pins.newWorkerImage,oldProfile,newProfile,oldHostImage,newHostImage:pins.newHostImage,
    observedWorker,timingDecision:pins.timingDecision};
}
