/** Actual read-only worker-image materialization. It cannot infer a new image,
 * publish it, prepare a change set, or fabricate future task revisions. */
import assert from 'node:assert/strict';
import {readAdaptiveReleaseBaseline} from './adaptive-release-baseline.js';
import {composeRuntimeRelease,type RuntimeReleaseInput} from './adaptive-runtime-release-ports.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';

export async function materializeAdaptiveWorkerRelease(options:{account:string;newWorkerImage:string;
  expectedExecutionHash:string;expectedControlHash:string;directory:string},call:ReleaseAwsCall,now:()=>number){
  const o=Object.freeze({...options});
  assert.match(o.account,/^\d{12}$/);
  assert.match(o.newWorkerImage,/^sha256:[a-f0-9]{64}$/);
  for(const hash of [o.expectedExecutionHash,o.expectedControlHash])assert.match(hash,/^sha256:[a-f0-9]{64}$/);
  const baseline=await readAdaptiveReleaseBaseline(call,o.account,now);
  const before=baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'];
  const other=baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'];
  assert.equal(before.templateHash,o.expectedExecutionHash,'reviewed execution baseline changed');
  assert.equal(other.templateHash,o.expectedControlHash,'reviewed control baseline changed');
  const resource=before.inventory.AdaptiveWorkerTask;
  assert.equal(resource?.type,'AWS::ECS::TaskDefinition');
  const beforeTask=await call('ecs:describe-task-definition',{taskDefinition:resource.physicalId,include:['TAGS']});
  assert.equal(beforeTask.taskDefinition?.taskDefinitionArn,resource.physicalId);
  assert.equal(beforeTask.taskDefinition.status,'ACTIVE');
  const containers=beforeTask.taskDefinition.containerDefinitions;
  assert(Array.isArray(containers)&&containers.length===1,'ambiguous worker container');
  const oldUri=containers[0].image;
  assert.match(oldUri,new RegExp(`^${o.account}\\.dkr\\.ecr\\.us-east-1\\.amazonaws\\.com/adaptive-rho-dev-workers@sha256:[a-f0-9]{64}$`));
  const oldWorkerImage=oldUri.split('@')[1];
  assert.notEqual(oldWorkerImage,o.newWorkerImage,'no image change');
  const input:RuntimeReleaseInput={account:o.account,before:before.template,other:other.template,
    beforeInventory:before.inventory,otherInventory:other.inventory,beforeTask,oldWorkerImage,newWorkerImage:o.newWorkerImage};
  const composition=composeRuntimeRelease('worker-image',input);
  // No local durable plan on observed drift or read error. A later mutation
  // still needs its own full fresh gates; this is not a transactional snapshot.
  const after=await readAdaptiveReleaseBaseline(call,o.account,now);
  assert.equal(after.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'].templateHash,before.templateHash);
  assert.equal(after.stacks['AdaptiveRhoPlatform-dev-ControlPlane'].templateHash,other.templateHash);
  assert.deepEqual(after.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'].inventory,before.inventory);
  assert.deepEqual(after.stacks['AdaptiveRhoPlatform-dev-ControlPlane'].inventory,other.inventory);
  const taskAgain=await call('ecs:describe-task-definition',{taskDefinition:resource.physicalId,include:['TAGS']});
  assert.deepEqual(taskAgain,beforeTask,'task drift during materialization');
  const store=new AdaptiveReleaseInputStore(o.directory);
  const inputHash=store.capture('worker-image',input);
  assert.equal(inputHash,composition.inputHash);
  return {phase:'worker-image' as const,inputHash,templateHash:releaseHash(composition.phase.template),
    reviewedEffectsHash:composition.reviewedEffectsHash,at:after.at,permissionsVerified:false as const,
    launchAuthorized:false as const,mutationAuthorized:false as const};
}
