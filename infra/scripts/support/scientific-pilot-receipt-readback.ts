/** Use the deployment's physical IDs and exact launch-plan version to
 * assemble the commissioned packet without publishing or starting anything. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {resolvePilotRelease,type ObservedPilotTasks} from '../../lib/pilot-release-resolver.js';
import {assemblePilotReceiptPacketV2,type PilotReceiptPacketInputV2} from '../../lib/scientific-pilot-receipt-packet-v2.js';
import {scientificStagesV2} from '../../lib/scientific-work-contract-v2.js';
import {assertPilotReadinessPinsV2} from '../../lib/scientific-pilot-live-qualification-v2.js';
import {readAdaptiveReleaseBaseline} from './adaptive-release-baseline.js';
import {observeQualifiedFunction,observeTaskDefinitions} from './adaptive-release-live-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

const functionKinds=['controller','dispatcher','observer','finalizer','validator'] as const;
const workflowKinds=['launch','observer','finalizerCompanion'] as const;
const workflowResources={launch:'ScientificV2LaunchWorkflow',observer:'ScientificV2ObserverWorkflow',
 finalizerCompanion:'ScientificV2FinalizerCompanion'} as const;
type PacketInput=PilotReceiptPacketInputV2;

export interface PilotReceiptReadbackInput extends
 Omit<PacketInput,'templates'|'functions'|'workflows'|'release'|'launchPlanReceipt'> {
 release:Omit<PacketInput['release'],'tasks'>;
 launchPlanVersionId:string;
 templateHashes:Record<keyof PacketInput['templates'],string>;
 functionVersionLogicalIds:Record<typeof functionKinds[number],string>;
 taskLogicalIds:Record<typeof scientificStagesV2[number],string>;
}

export async function captureScientificPilotPacketV2(input:PilotReceiptReadbackInput,call:ReleaseAwsCall,clock:()=>number){
 const account=input.release.oldPlan.account,versionId=input.launchPlanVersionId;
 assert.match(account,/^[0-9]{12}$/);
 const readiness=assertPilotReadinessPinsV2(input.readiness,account);
 assert(typeof versionId==='string'&&versionId.length>0&&Buffer.byteLength(versionId)<=1024&&!/[\x00-\x1f\x7f]/.test(versionId));
 assert(!['null','PENDING','UNPUBLISHED'].includes(versionId),'exact launch-plan VersionId required');
 const identity=await call('sts:get-caller-identity',{});
 assert.equal(identity.Account,account);
 assert.match(identity.Arn,new RegExp('^arn:aws:sts::'+account+':assumed-role/AdaptiveRhoPlatformDeploymentRole/'));
 const baseline=await readAdaptiveReleaseBaseline(call,account,clock);
 const execution=baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'],control=baseline.stacks['AdaptiveRhoPlatform-dev-ControlPlane'];
 assert.equal(execution.templateHash,input.templateHashes.ExecutionPlane,'ExecutionPlane deployment readback drift');
 assert.equal(control.templateHash,input.templateHashes.ControlPlane,'ControlPlane deployment readback drift');

 const td=await observeTaskDefinitions(execution.template,execution.inventory,
  scientificStagesV2.map(stage=>input.taskLogicalIds[stage]),call);
 const tasks=Object.fromEntries(scientificStagesV2.map(stage=>[stage,
  td[input.taskLogicalIds[stage]].taskDefinition.taskDefinitionArn])) as unknown as ObservedPilotTasks;
 const release={...input.release,tasks},resolved=resolvePilotRelease(release);
 const key='scientific-v2/launch-plans/'+resolved.plan.campaignId+'/'+resolved.planHash.slice(7)+'.json';
 const artifact=await call('s3:get-object',{Bucket:'adaptive-rho-dev-artifacts-'+account+'-us-east-1',
  ExpectedBucketOwner:account,Key:key,VersionId:versionId,ChecksumMode:'ENABLED'});
 assert.equal(artifact.VersionId,versionId,'launch-plan service returned a different VersionId');
 assert.equal(artifact.ContentLength,resolved.planBytes.length);
 assert.equal(artifact.ServerSideEncryption,'AES256');
 const body=Buffer.from(artifact.Body);
 assert(body.equals(resolved.planBytes),'published launch-plan bytes differ from exact resolved release');
 const launchPlanReceipt={key,version_id:versionId,bytes:body.length,sha256:contentHash(body)};

 const functions:PacketInput['functions']=[];
 for(const kind of functionKinds){
  const id=input.functionVersionLogicalIds[kind];
  const expectedRef='ScientificV2'+kind[0].toUpperCase()+kind.slice(1)+'Function';
  assert.deepEqual(execution.template.Resources[id]?.Properties?.FunctionName,{Ref:expectedRef},'version logical ID points to the wrong function');
  const observation=await observeQualifiedFunction(execution.template,execution.inventory,id,call);
  assert.notEqual(observation.concurrency.ReservedConcurrentExecutions,0);
  functions.push(observation.function);
 }
 const gate='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-v2-gate';
 const gatePhysical=control.inventory.ScientificV2GateBCAB9F22;
 assert.equal(gatePhysical?.type,'AWS::Lambda::Function');
 assert([gate,gate.split(':').at(-1)].includes(gatePhysical.physicalId),'gate physical identity drift');
 functions.push(await call('lambda:get-function',{FunctionName:gate}));
 functions.push(await call('lambda:get-function',{FunctionName:readiness.watchdogArn}));

 const workflow=async(arn:string)=>{
  const result=await call('stepfunctions:describe-state-machine',{stateMachineArn:arn});
  assert.equal(result.stateMachineArn,arn);
  return result;
 };
 const workflows:PacketInput['workflows']=[];
 for(const kind of workflowKinds){
  const id=workflowResources[kind]+'Version',resource=execution.inventory[id];
  assert.equal(resource?.type,'AWS::StepFunctions::StateMachineVersion');
  assert.deepEqual(execution.template.Resources[id]?.Properties?.StateMachineArn,{Ref:workflowResources[kind]});
  workflows.push(await workflow(resource.physicalId));
 }
 const parent='arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-scientific-v2';
 assert.equal(control.inventory.ScientificV2Workflow80641A01?.physicalId,parent);
 workflows.push(await workflow(parent));

 // Read again after capture so simultaneous Cutover cannot silently mix receipts.
 for(const [suffix,stack] of Object.entries({ExecutionPlane:execution,ControlPlane:control})){
  const name='AdaptiveRhoPlatform-dev-'+suffix;
  const state=await call('cloudformation:describe-stacks',{StackName:name});
  assert(state.Stacks?.length===1&&!state.NextToken);
  assert.equal(state.Stacks[0].StackStatus,stack.status,'stack changed during receipt capture');
  const reply=await call('cloudformation:get-template',{StackName:name,TemplateStage:'Original'});
  const observed=typeof reply.TemplateBody==='string'?JSON.parse(reply.TemplateBody):reply.TemplateBody;
  assert.equal(contentHash(Buffer.from(JSON.stringify(observed))),stack.templateHash,'stack changed during receipt capture');
 }
 return assemblePilotReceiptPacketV2({...input,release,launchPlanReceipt,functions,workflows,
  templates:{ExecutionPlane:{expectedHash:input.templateHashes.ExecutionPlane,observed:execution.template},
   ControlPlane:{expectedHash:input.templateHashes.ControlPlane,observed:control.template}}});
}
