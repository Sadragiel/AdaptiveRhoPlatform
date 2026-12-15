import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {observeAdaptiveRuntimeRelease,type AdaptiveRuntimeRenewalPins} from '../scripts/support/adaptive-runtime-phase-observer.js';
import {bindingFixture} from './fixtures/adaptive-binding-release.js';import {releaseHash} from '../lib/adaptive-release-transaction.js';
const root=resolve(__dirname,'../..'),digest=(c:string)=>'sha256:'+c.repeat(64),timingDecision={decision:readFileSync(resolve(root,'configs/adaptive-technical-envelope-6x120-20260917.json')),
  prior:readFileSync(resolve(root,'configs/adaptive-technical-envelope.json')),operating:readFileSync(resolve(root,'configs/adaptive-operating-budget-review-20260917.json'))};
const pins:AdaptiveRuntimeRenewalPins={newWorkerImage:digest('a'),newHostImage:digest('b'),codeRevision:'c'.repeat(40),workerPackageHash:digest('d'),workerRuntimeHash:digest('e'),
  workerDllSha256:digest('f'),hostPackageHash:digest('1'),hostCodeHash:digest('2'),hostRuntimeManifestHash:digest('3'),timingDecision};
function view(phase:'worker-image'|'disabled-hosts'){
  const f=bindingFixture(false),account=f.account,oldTask={taskDefinition:{taskDefinitionArn:f.beforeInventory.AdaptiveWorkerTask.physicalId,status:'ACTIVE',family:'adaptive-rho-dev-adaptive-execution',revision:1,
    containerDefinitions:[{name:'worker',image:f.before.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image}],taskRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
    executionRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`}},next=structuredClone(f.before),inventory=structuredClone(f.beforeInventory),
    nextArn=oldTask.taskDefinition.taskDefinitionArn.replace(/:\d+$/,':17');
  if(phase==='disabled-hosts'){next.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${pins.newWorkerImage}`;inventory.AdaptiveWorkerTask.physicalId=nextArn;}
  const observed={taskDefinition:nextArn,imageDigest:pins.newWorkerImage,oldRevisionActive:true,launchAuthorized:false};
  return {f,oldTask,view:{context:{phase} as any,baseline:{stacks:{'AdaptiveRhoPlatform-dev-ExecutionPlane':{template:next,inventory,templateHash:releaseHash(next),status:'UPDATE_COMPLETE'},
    'AdaptiveRhoPlatform-dev-ControlPlane':{template:f.other,inventory:f.otherInventory,templateHash:releaseHash(f.other),status:'UPDATE_COMPLETE'}}} as any,
    predecessor:()=>({qualified:{worker:observed},retained:{oldWorker:oldTask}})} as any};
}
test('worker phase reads the actual current task and never predicts its revision',async()=>{const x=view('worker-image'),calls:any[]=[];
  const input:any=await observeAdaptiveRuntimeRelease(x.view,pins,async(op,q)=>{calls.push({op,q});return x.oldTask;});
  assert.equal(input.beforeTask.taskDefinition.taskDefinitionArn,x.oldTask.taskDefinition.taskDefinitionArn);assert.equal(input.newWorkerImage,pins.newWorkerImage);assert.equal(calls.length,1);
});
test('disabled host phase binds the actual renewed task and approved 120 second timing',async()=>{const x=view('disabled-hosts'),input:any=await observeAdaptiveRuntimeRelease(x.view,pins,async()=>{throw Error('unexpected call');});
  assert.equal(input.newProfile.runtime.taskDefinition,x.view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'].inventory.AdaptiveWorkerTask.physicalId);
  assert.equal(input.newProfile.runtime.imageDigest,pins.newWorkerImage);assert.equal(input.newProfile.runtime.taskSeconds,120);assert.equal(input.oldProfile.runtime.taskSeconds,60);
  assert.notEqual(input.newProfile.runtimeInventoryHash,input.oldProfile.runtimeInventoryHash);assert.equal(input.observedWorker.oldRevisionActive,true);
});
