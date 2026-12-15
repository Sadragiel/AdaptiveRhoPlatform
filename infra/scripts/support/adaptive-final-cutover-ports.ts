/** Last two release adapters. Strong registry reads, exact upstream versions,
 * whole parent graph, workload IAM and opposite-plane readiness are mandatory.
 * No registry writer, direct activation API, funding or run entry point. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {patchAdaptiveParentCutover,type AdaptiveParentCutover} from '../../lib/adaptive-parent-cutover.js';
import {activateScientificUpstreamProposalV2} from '../../lib/scientific-upstream-cutover-v2.js';
import {scientificUpstreamRegistryKeyV2,readScientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import {inspectUpstreamFunctionV2} from '../../lib/scientific-upstream-deployment-v2.js';
import {reviewAdaptiveCutoverRelease} from '../../lib/adaptive-cutover-release-review.js';
import {parseLaunchPlanV2} from '../../lib/scientific-launch-plan-v2.js';
import {createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseCfnDependencies,type ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
import {inspectReleaseIamDocuments,resolveReleaseIamValue} from './adaptive-release-iam-readback.js';
import {upstreamFunctionProof,upstreamWorkflowProof} from './scientific-upstream-release-ports.js';
const parentId='ScientificV2Workflow80641A01',parentRole='ScientificV2Role0FB26769',kinds=['Validator','Finalizer','Controller','Observer','Dispatcher'] as const;
type Observation={function:any;concurrency:any};
export interface FinalCutoverInput {
  account:string;before:any;other:any;beforeInventory:ReleaseInventory;otherInventory:ReleaseInventory;
  phase:'parent-cutover'|'upstream-activation';profile:ScientificUpstreamProfileV2;row:any;planRaw:string;
  observations:Record<typeof kinds[number],Observation>;retained:Record<string,any>;tasks:Record<string,any>;
  /** Parent recipe is carried through activation so its complete installed
   * graph can still be checked, not just three ARNs in a caller summary. */
  parent:AdaptiveParentCutover;parentBaseline:any;parentBaselineHash:string;
}
export type FinalCutoverDependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>&{
  /** Full live adaptive readiness (including scheduled watchdog, reservations,
   * finances and group authority). Production group driver must implement it. */
  readiness(input:FinalCutoverInput,stage:'before'|'after',call:ReleaseAwsCall):Promise<{at:number;inputHash:string;adaptiveReadbackHash:string;financialEvidenceHash:string;quiescenceEvidenceHash:string;approvalEvidenceHash:string}>;
};
export function composeFinalCutoverRelease(raw:FinalCutoverInput){
  const input=structuredClone(raw),isParent=input.phase==='parent-cutover';assert(['parent-cutover','upstream-activation'].includes(input.phase));
  assert.equal(input.account,input.profile.account);const binding=readScientificUpstreamRegistryItemV2(input.profile,input.row);
  assert.equal(contentHash(Buffer.from(input.planRaw)),input.profile.plan.sha256);assert.equal(Buffer.byteLength(input.planRaw),input.profile.plan.bytes);
  const launch=parseLaunchPlanV2(Buffer.from(input.planRaw));
  assert.equal(input.parent.parentCampaign,input.profile.campaignId);assert.equal(input.parent.configurationHash,input.profile.configurationHash);
  assert.deepEqual(input.parent.upstreamRegistryRow,input.row);assert.deepEqual(upstreamFunctionProof(input.parent.dispatcherFunction),upstreamFunctionProof(input.observations.Dispatcher.function));
  const execution=isParent?input.other:input.before,inventory=isParent?input.otherInventory:input.beforeInventory;
  const expected={Validator:input.profile.validator.functionArn,Finalizer:input.profile.completion.finalizerArn,Controller:binding.launch.controllerArn,
    Observer:binding.launch.observerPlan.functionArn,Dispatcher:binding.dispatcher.dispatcherArn};
  const retainedIds=Object.keys(execution.Resources).filter(id=>id.startsWith('ScientificV2')&&['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(execution.Resources[id].Type)).sort();
  assert.deepEqual(Object.keys(input.retained).sort(),retainedIds);
  for(const id of retainedIds){const v=input.retained[id];assert.equal(v.Configuration?.FunctionArn??v.stateMachineArn,inventory[id].physicalId);
    if(v.Configuration)input.retained[id]=upstreamFunctionProof(v);else assert.equal(v.status,'ACTIVE');}
  for(const kind of kinds){const v=input.observations[kind];assert.equal(v.function.Configuration.FunctionArn,expected[kind]);inspectUpstreamFunctionV2(execution,kind,v.function,v.concurrency);
    const id=retainedIds.find(k=>inventory[k].physicalId===expected[kind]);assert(id);assert.deepEqual(upstreamFunctionProof(v.function),input.retained[id]);v.function=upstreamFunctionProof(v.function);}
  const taskIds=['Generation','Evaluation','Training','Selection'].map(k=>'ScientificV2'+k+'Task');assert.deepEqual(Object.keys(input.tasks).sort(),taskIds.slice().sort());
  for(const [n,stage] of ['generation','evaluation','training','selection'].entries()){const t=input.tasks[taskIds[n]].taskDefinition;assert.equal(t.status,'ACTIVE');
    assert.equal(t.taskDefinitionArn,launch.stages[stage as keyof typeof launch.stages].taskDefinition);assert.match(t.taskDefinitionArn,new RegExp(`^arn:aws:ecs:us-east-1:${input.account}:task-definition/adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`));}
  const parentProjection=patchAdaptiveParentCutover(input.parentBaseline,input.parentBaselineHash,input.parent);
  if(isParent)assert.deepEqual(input.before,input.parentBaseline);else assert.deepEqual(input.other,parentProjection.template,'installed parent differs from whole adaptive graph');
  const projection=isParent?parentProjection:activateScientificUpstreamProposalV2(input.before,releaseHash(input.before),input.profile,input.row,input.observations);
  const changed:Record<string,string[]>=isParent?{[parentId]:['DefinitionString','RoleArn'],ScientificV2RoleDefaultPolicy9858D04E:['PolicyDocument']}:
    Object.fromEntries(kinds.map(k=>['ScientificV2'+k+'Function',['ReservedConcurrentExecutions']]));
  const equivalent:Record<string,string[]>={};
  if(!isParent){
    // Enabling the five pinned upstream functions can make CloudFormation's
    // detailed view re-materialize the already installed controller and
    // scientific workflows. Each admissible row is a complete-resource no-op;
    // the shared reviewer additionally pins the sole Definition property and
    // all replacement/recreation/source metadata.
    for(const id of ['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow']){
      const workflow=input.before.Resources[id];
      assert.equal(workflow?.Type,'AWS::StepFunctions::StateMachine');
      if(id==='AdaptiveControllerWorkflow'){
        assert.equal(workflow.DeletionPolicy,'Retain');assert.equal(workflow.UpdateReplacePolicy,'Retain');
      }
      assert.equal(workflow.Properties?.StateMachineType,'STANDARD');
      assert.deepEqual(projection.template.Resources[id],workflow);
      equivalent[id]=['Definition'];
    }
  }
  const effects={added:projection.added,modified:projection.modified,removed:projection.removed,changed,equivalent,optionalRetainedReplacements:[] as string[]};
  return {input,projection,effects,parentProjection,retainedIds,taskIds,expected,inputHash:releaseHash(input),templateHash:releaseHash(projection.template),baselineHash:releaseHash(input.before),reviewedEffectsHash:releaseHash(effects)};
}
export function createFinalCutoverPorts(plan:ReleaseTransactionPlan,raw:FinalCutoverInput,d:FinalCutoverDependencies){
  const c=composeFinalCutoverRelease(raw),{input,projection}=c,isParent=input.phase==='parent-cutover';assert.equal(plan.phase,input.phase);assert.equal(plan.inputHash,c.inputHash);
  assert.equal(typeof d.readiness,'function','opposite-plane readiness inspector required');
  const originalExecution=isParent?input.other:input.before,executionInventory=isParent?input.otherInventory:input.beforeInventory;
  const iamIds=[...['Generation','Evaluation','Training','Selection','Validator','Finalizer','FinalizerCompanion','Controller','Dispatcher','Observer','ObserverWorkflow','LaunchWorkflow'].map(k=>'ScientificV2'+k+'Role'),
    'ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'];
  async function inspect(template:any,inventory:ReleaseInventory,call:ReleaseAwsCall,stage:'before'|'after'){
    const gate=await d.readiness(input,stage,call);assert(Number.isSafeInteger(gate.at)&&gate.at<=d.now()&&d.now()-gate.at<=300);assert.equal(gate.inputHash,c.inputHash);
    for(const k of ['adaptiveReadbackHash','financialEvidenceHash','quiescenceEvidenceHash','approvalEvidenceHash'] as const)assert.match(gate[k],/^sha256:[a-f0-9]{64}$/);
    const key=scientificUpstreamRegistryKeyV2(input.profile.campaignId),r=await call('dynamodb:get-item',{TableName:'adaptive-rho-dev-control-metadata',ConsistentRead:true,Key:{pk:{S:key.pk},sk:{S:key.sk}}});
    assert(r.Item);const row=Object.fromEntries(Object.entries<any>(r.Item).map(([k,v])=>{assert.deepEqual(Object.keys(v),['S']);assert.equal(typeof v.S,'string');return[k,v.S];}));
    readScientificUpstreamRegistryItemV2(input.profile,row);assert.deepEqual(row,input.row,'sealed routing drift');
    const ref=input.profile.plan,obj=await call('s3:get-object',{Bucket:`adaptive-rho-dev-artifacts-${input.account}-us-east-1`,ExpectedBucketOwner:input.account,Key:ref.key,VersionId:ref.version,ChecksumMode:'ENABLED'});
    assert.equal(obj.VersionId,ref.version);assert.equal(obj.ContentLength,ref.bytes);assert.equal(obj.ServerSideEncryption,'AES256');assert.equal(contentHash(Buffer.from(obj.Body)),ref.sha256);assert.equal(Buffer.from(obj.Body).toString('utf8'),input.planRaw);
    const retained:Record<string,any>={};
    for(const id of c.retainedIds){const v=input.retained[id],arn=executionInventory[id].physicalId,actual=v.Configuration?upstreamFunctionProof(await call('lambda:get-function',{FunctionName:arn})):
      upstreamWorkflowProof(await call('stepfunctions:describe-state-machine',{stateMachineArn:arn}));assert.deepEqual(actual,v.Configuration?upstreamFunctionProof(v):upstreamWorkflowProof(v));retained[id]=actual;}
    for(const id of c.taskIds){const t=input.tasks[id],actual=await call('ecs:describe-task-definition',{taskDefinition:t.taskDefinition.taskDefinitionArn,include:['TAGS']});assert.deepEqual(actual,t,'pinned upstream task drift');assert.equal(actual.taskDefinition.status,'ACTIVE');retained[id]=actual;}
    const execution=isParent?originalExecution:template,ei=isParent?executionInventory:inventory,functions:Record<string,any>={};
    for(const kind of kinds){const p=execution.Resources['ScientificV2'+kind+'Function'].Properties,concurrency=await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName});
      assert.equal(concurrency.ReservedConcurrentExecutions,p.ReservedConcurrentExecutions);const latest=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:p.FunctionName}));
      const norm=(v:any)=>{const n=structuredClone(v);for(const k of ['FunctionArn','Version','RevisionId','LastModified','Description'])delete n.Configuration[k];return n;};
      assert.equal(latest.Configuration.Version,'$LATEST');assert.equal(latest.Configuration.FunctionArn,c.expected[kind].replace(/:\d+$/,''));assert.equal(latest.Configuration.Description,p.Description??'');
      assert.deepEqual(norm(latest),norm(input.observations[kind].function));functions[kind]={latest,concurrency};}
    const upstreamIam=await inspectReleaseIamDocuments(execution,ei,input.account,iamIds,call);
    const parent=isParent?template:input.other,pi=isParent?inventory:input.otherInventory,p=parent.Resources[parentId].Properties,
      workflow=await call('stepfunctions:describe-state-machine',{stateMachineArn:pi[parentId].physicalId}),resolve=(v:any)=>resolveReleaseIamValue(v,parent,pi,input.account);
    assert.equal(workflow.stateMachineArn,pi[parentId].physicalId);assert.equal(workflow.name,p.StateMachineName);assert.equal(workflow.status,'ACTIVE');assert.equal(workflow.type,p.StateMachineType);
    assert.equal(workflow.roleArn,resolve(p.RoleArn));assert.deepEqual(JSON.parse(workflow.definition),JSON.parse(resolve(p.DefinitionString)));
    const logging={level:p.LoggingConfiguration.Level,includeExecutionData:p.LoggingConfiguration.IncludeExecutionData,destinations:p.LoggingConfiguration.Destinations.map((v:any)=>({cloudWatchLogsLogGroup:{logGroupArn:resolve(v.CloudWatchLogsLogGroup.LogGroupArn)}}))};
    assert.deepEqual(workflow.loggingConfiguration,logging);assert.deepEqual(workflow.tracingConfiguration,{enabled:p.TracingConfiguration?.Enabled??false});
    const parentIam=await inspectReleaseIamDocuments(parent,pi,input.account,[parentRole],call);
    return {qualified:{row,functions,upstreamIam,parentIam,workflow:upstreamWorkflowProof(workflow),gate,launchAuthorized:false},retained};
  }
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:projection.template,beforeInventory:input.beforeInventory,
    otherInventory:input.otherInventory,input,effects:c.effects},{...d,
    review:(s,x,t)=>{reviewAdaptiveCutoverRelease(plan.stack,input.before,projection,c.effects,s,x,t);},
    async inspectResources(inventory,call){await inspect(input.before,inventory,call,'before');},async readback(inventory,call){return inspect(projection.template,inventory,call,'after');},
  });
}
