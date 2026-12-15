/** Full-template and two-view cutover review. Unknown dependent changes stop
 * the release; a successful CloudFormation preview is not activation authority. */
import assert from 'node:assert/strict';
import {releaseHash} from './adaptive-release-transaction.js';
import {upstreamIamDependentEffects} from './scientific-upstream-iam-release-review.js';
const watchdogPermissionId='WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1';
const passiveWorkflowIds=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const;
export function executionCutoverEffects(before:any,projection:any){
  const dependencies=upstreamIamDependentEffects(before,projection.modified),equivalent={...dependencies.equivalent};
  for(const id of projection.modified)delete equivalent[id];
  // Alias/function updates can cause an equivalent URL update, but replacing
  // a live worker endpoint is NOT approved by this adapter.
  equivalent.AdaptiveGatewayUrl=['TargetFunctionArn'];
  // The task role and the gateway URL are both intrinsic inputs of the same
  // retained task definition. CloudFormation can therefore report the exact
  // no-op dependency expansion as two properties even though the complete
  // before/after task resource remains byte-for-byte equivalent.
  assert.deepEqual(equivalent.AdaptiveWorkerTask,['TaskRoleArn']);
  equivalent.AdaptiveWorkerTask=['ContainerDefinitions','TaskRoleArn'];
  // Updating the watchdog function can make CloudFormation re-evaluate the
  // existing CDK-generated schedule permission. This is a passive dependency,
  // not authority to change or replace the permission. Pin both its logical
  // identity and complete template semantics before admitting the one preview
  // property CloudFormation reports for that re-evaluation.
  const watchdogPermission=before.Resources[watchdogPermissionId];
  assert.equal(watchdogPermission?.Type,'AWS::Lambda::Permission');
  assert.deepEqual(watchdogPermission.Properties,{
    Action:'lambda:InvokeFunction',
    FunctionName:{'Fn::GetAtt':['Watchdog5D8A444B','Arn']},
    Principal:'events.amazonaws.com',
    SourceArn:{'Fn::GetAtt':['WatchdogScheduleC50FCB48','Arn']},
  });
  assert.deepEqual(projection.template.Resources[watchdogPermissionId],watchdogPermission);
  equivalent[watchdogPermissionId]=['FunctionName','SourceArn'];
  // Execution cutover changes controller-owned roles and functions. The
  // detailed CloudFormation view can consequently re-materialize the existing
  // controller Definition even though the complete workflow resource is
  // unchanged. Admit only this exact retained STANDARD workflow and only its
  // no-op Definition row; the two-view reviewer below still requires the full
  // deterministic dependency-set orientation.
  for(const id of passiveWorkflowIds){const workflow=before.Resources[id];
    assert.equal(workflow?.Type,'AWS::StepFunctions::StateMachine');
    if(id==='AdaptiveControllerWorkflow'){
      assert.equal(workflow.DeletionPolicy,'Retain');
      assert.equal(workflow.UpdateReplacePolicy,'Retain');}
    assert.equal(workflow.Properties?.StateMachineType,'STANDARD');
    assert.deepEqual(projection.template.Resources[id],workflow);
    equivalent[id]=['Definition'];}
  const changed:Record<string,string[]>={};
  for(const id of projection.modified){const a=before.Resources[id],b=projection.template.Resources[id];
    changed[id]=Object.keys({...a.Properties,...b.Properties}).filter(k=>releaseHash(a.Properties[k]??null)!==releaseHash(b.Properties[k]??null));
    if(a.Type==='AWS::Lambda::Function')changed[id].push('Role');
  }
  return {added:projection.added,modified:projection.modified,removed:projection.removed,changed,equivalent,
    optionalRetainedReplacements:dependencies.optionalRetainedReplacements.filter(id=>!projection.modified.includes(id)),watchdogWillBeInvoked:true};
}
export function reviewAdaptiveCutoverRelease(stack:string,before:any,projection:any,effects:{changed:Record<string,string[]>;equivalent:Record<string,string[]>;optionalRetainedReplacements:string[]},standard:any,detailed:any,proposed:any){
  assert.deepEqual(proposed,projection.template);assert.deepEqual(projection.removed,[]);
  assert(standard.ChangeSetId&&standard.StackId);assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
  const primary=[...projection.added,...projection.modified].sort(),equivalent=Object.keys(effects.equivalent).sort(),dependencySets:string[][]=[];
  const core=(v:any)=>v.Changes.filter((x:any)=>primary.includes(x.ResourceChange.LogicalResourceId)).map((x:any)=>{const r=x.ResourceChange;return [r.LogicalResourceId,r.ResourceType,r.Action,r.Replacement??'False',r.Scope??[],r.PolicyAction??''];}).sort((a:any,b:any)=>a[0].localeCompare(b[0]));
  for(const view of [standard,detailed]){
    assert.equal(view.StackName,stack);assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
    assert(!view.NextToken&&!view.IncludeNestedStacks);assert(Array.isArray(view.Changes));const seen=new Set<string>();
    for(const entry of view.Changes){assert.equal(entry.Type,'Resource');const r=entry.ResourceChange,id=r.LogicalResourceId,v=proposed.Resources[id];
      assert(v&&!seen.has(id));seen.add(id);assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);assert.equal(r.ResourceType,v.Type);
      if(projection.added.includes(id)){assert(!before.Resources[id]);assert.equal(r.Action,'Add');assert(!r.Replacement||r.Replacement==='False');continue;}
      assert.equal(r.Action,'Modify');assert.deepEqual(r.Scope,['Properties']);assert(r.Details?.length);
      const allowed=effects.changed[id]??effects.equivalent[id];assert(allowed,'unexpected cutover change: '+id);
      if(!effects.changed[id])assert.deepEqual(v,before.Resources[id]);
      const retainedEquivalent=!effects.changed[id]&&['AWS::Lambda::Url','AWS::ECS::TaskDefinition'].includes(v.Type),
        passivePermission=!effects.changed[id]&&id===watchdogPermissionId&&v.Type==='AWS::Lambda::Permission',
        passiveWorkflow=!effects.changed[id]&&v.Type==='AWS::StepFunctions::StateMachine'&&allowed.length===1&&allowed[0]==='Definition',
        optional=effects.optionalRetainedReplacements.includes(id)||retainedEquivalent;
      const retainedWorkerDependency=!effects.changed[id]&&id==='AdaptiveWorkerTask';
      if(optional){if(retainedWorkerDependency)assert.equal(r.Replacement,'Conditional');else assert(['False','True','Conditional'].includes(r.Replacement));
        assert.equal(v.DeletionPolicy,'Retain');assert.equal(v.UpdateReplacePolicy,'Retain');
        assert(!r.PolicyAction||['Retain','ReplaceAndRetain'].includes(r.PolicyAction));
        if(r.Replacement!=='False'&&r.PolicyAction)assert.equal(r.PolicyAction,'ReplaceAndRetain');
      }else if(passivePermission){assert(['False','Conditional'].includes(r.Replacement));assert(!r.PolicyAction);
      }else if(passiveWorkflow){assert.equal(r.Replacement,'False');assert(!r.PolicyAction);
        if(id==='AdaptiveControllerWorkflow'){assert.equal(v.DeletionPolicy,'Retain');assert.equal(v.UpdateReplacePolicy,'Retain');}
      }else{assert.equal(r.Replacement,'False');assert(!r.PolicyAction||r.PolicyAction==='Retain');}
      for(const detail of r.Details){assert.equal(detail.Target?.Attribute,'Properties');assert(allowed.includes(detail.Target.Name),'unreviewed cutover property');
        assert(optional||passivePermission?['Never','Always','Conditionally'].includes(detail.Target.RequiresRecreation):detail.Target.RequiresRecreation==='Never');
        if(retainedWorkerDependency){assert.equal(detail.Evaluation,'Dynamic');assert.equal(detail.ChangeSource,'ResourceAttribute');
          assert.equal(detail.CausingEntity,detail.Target.Name==='TaskRoleArn'?'AdaptiveWorkerRole.Arn':'AdaptiveGatewayUrl.FunctionUrl');}
        if(passivePermission){assert.equal(detail.Evaluation,'Dynamic');assert.equal(detail.ChangeSource,'ResourceAttribute');
          assert.equal(detail.CausingEntity,detail.Target.Name==='FunctionName'?'Watchdog5D8A444B.Arn':'WatchdogScheduleC50FCB48.Arn');}
        if(passiveWorkflow){assert.equal(detail.Target.Name,'Definition');if(detail.Target.Path!==undefined)assert.equal(detail.Target.Path,'/Properties/Definition');
          assert.equal(detail.Evaluation,'Static');assert.equal(detail.ChangeSource,'DirectModification');assert.equal(detail.CausingEntity,undefined);}}
      if(retainedWorkerDependency)assert.deepEqual(r.Details.map((detail:any)=>detail.Target.Name).sort(),['ContainerDefinitions','TaskRoleArn']);
      if(passivePermission)assert.deepEqual(r.Details.map((detail:any)=>detail.Target.Name).sort(),['FunctionName','SourceArn']);
      if(passiveWorkflow)assert.deepEqual(r.Details.map((detail:any)=>detail.Target.Name),['Definition']);
    }
    assert.deepEqual([...seen].filter(id=>!effects.equivalent[id]).sort(),[...projection.added,...projection.modified].sort());
    dependencySets.push([...seen].filter(id=>effects.equivalent[id]).sort());
  }
  assert.deepEqual(core(standard),core(detailed),'cutover primary preview rows disagree');
  const empty:string[]=[],workflow=equivalent.filter(id=>proposed.Resources[id].Type==='AWS::StepFunctions::StateMachine'),intrinsic=equivalent.filter(id=>!workflow.includes(id));
  const pair=dependencySets.map(set=>JSON.stringify(set)).sort(),allowedPairs=[[empty,empty],[equivalent,equivalent],[intrinsic,workflow]]
    .map(sets=>sets.map(set=>JSON.stringify(set)).sort());
  assert(allowedPairs.some(allowed=>JSON.stringify(allowed)===JSON.stringify(pair)),'cutover dependency views are partial, extra or incompatible');
  return {reviewPassed:true,templateHash:releaseHash(proposed),executeAuthorized:false};
}
