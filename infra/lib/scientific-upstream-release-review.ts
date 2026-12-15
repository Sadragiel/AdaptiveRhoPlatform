/** Strict two-view review of the five inert upstream phases. Full template
 * equality is mandatory; unchanged workflow-version expressions can still
 * replace physical versions and are explicitly enumerated and retained. */
import assert from 'node:assert/strict';
import {releaseHash} from './adaptive-release-transaction.js';
import {scientificWorkflowVersionDescriptionV2} from './scientific-upstream-deployment-v2.js';

export interface UpstreamReleaseProjection {
  phase:string;template:any;added:string[];modified:string[];removed:string[];
  retainedVersionReplacements?:string[];
}
export function upstreamReleaseEffects(p:UpstreamReleaseProjection){
  return {added:p.added,modified:p.modified,removed:p.removed,retainedReplacements:p.retainedVersionReplacements??[]};
}
export function reviewScientificUpstreamRelease(before:any,projection:UpstreamReleaseProjection,standard:any,detailed:any,proposed:any){
  // The active-campaign projections use the same strict change-set transport
  // and reviewer, but never inherit first-install's disabled-host assumptions.
  assert(['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows',
    'active-validator','active-finalizer','active-finalizer-after-validator','active-companion','active-registered-hosts','active-workflows','active-remaining-workflows'].includes(projection.phase));
  assert.deepEqual(proposed,projection.template);assert.deepEqual(projection.removed,[]);
  const replacements=projection.retainedVersionReplacements??[],expected=[...new Set([...projection.added,...projection.modified,...replacements])].sort(),
    // The observed active registered-hosts change set also surfaces the
    // unchanged controller definition. Other later phases still reject it.
    passiveWorkflowDependencies=[...(['active-validator','active-finalizer-after-validator','active-companion','active-registered-hosts','active-remaining-workflows'].includes(projection.phase)?
      ['AdaptiveControllerWorkflow']:[]),
      'ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].filter(id=>!expected.includes(id));
  assert.equal(new Set(replacements).size,replacements.length);assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert(standard.ChangeSetId);
  assert.equal(standard.StackId,detailed.StackId);assert(standard.StackId);
  const core=(c:any)=>c.Changes.filter((x:any)=>!passiveWorkflowDependencies.includes(x.ResourceChange.LogicalResourceId)).map((x:any)=>{const r=x.ResourceChange;return [r.LogicalResourceId,r.ResourceType,r.Action,r.Replacement??'False',r.Scope??[]];})
    .sort((a:any,b:any)=>a[0].localeCompare(b[0]));
  if(projection.phase==='active-remaining-workflows'){
    const passiveIds=(view:any)=>view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId)
      .filter((id:string)=>passiveWorkflowDependencies.includes(id)).sort();
    assert.deepEqual(passiveIds(standard),[],'unexpected standard-view passive effects');
    assert.deepEqual(passiveIds(detailed),['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion'],
      'incomplete or unrelated detailed-view passive effects');
  }
  const hasCompanionRoleArnEffect=projection.phase==='active-companion'&&[standard,detailed].some((view:any)=>
    view.Changes.some((x:any)=>x.ResourceChange?.LogicalResourceId==='ScientificV2FinalizerCompanion'&&
      x.ResourceChange.Details?.some((detail:any)=>detail.Target?.Name==='RoleArn')));
  const companionRoleArnContext=hasCompanionRoleArnEffect?(()=>{
    const id='ScientificV2FinalizerCompanion',row=detailed.Changes.find((x:any)=>x.ResourceChange?.LogicalResourceId===id)?.ResourceChange;
    assert(row,'active companion detailed effect absent');
    assert.deepEqual(proposed.Resources[id].Properties.RoleArn,before.Resources[id].Properties.RoleArn,
      'active companion role identity changed');
    assert.equal(typeof row.BeforeContext,'string','active companion before context absent');
    assert.equal(typeof row.AfterContext,'string','active companion after context absent');
    const beforeContext=JSON.parse(row.BeforeContext),afterContext=JSON.parse(row.AfterContext);
    assert.equal(typeof beforeContext.Properties?.RoleArn,'string','active companion before RoleArn absent');
    assert.equal(afterContext.Properties?.RoleArn,beforeContext.Properties.RoleArn,
      'active companion resolved RoleArn changed');
    return beforeContext.Properties.RoleArn;
  })():undefined;
  for(const view of [standard,detailed]){
    assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
    assert(!view.NextToken&&!view.IncludeNestedStacks);assert(Array.isArray(view.Changes));
    const ids=view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId).sort(),passive=ids.filter((id:string)=>passiveWorkflowDependencies.includes(id));
    assert.deepEqual(ids.filter((id:string)=>!passiveWorkflowDependencies.includes(id)),expected);
    assert(passive.length===0||releaseHash(passive)===releaseHash([...passiveWorkflowDependencies].sort()),'partial passive workflow dependency effects');
    for(const x of view.Changes){assert.equal(x.Type,'Resource');const r=x.ResourceChange,id=r.LogicalResourceId,after=proposed.Resources[id],old=before.Resources[id];
      assert(!r.ModuleInfo&&!r.ChangeSetId);assert.equal(r.ResourceType,after.Type);assert(!r.ResourceDriftIgnoredAttributes?.length);
      if(passiveWorkflowDependencies.includes(id)){
        assert(!projection.added.includes(id)&&!projection.modified.includes(id)&&!replacements.includes(id));
        assert.deepEqual(after,old,'passive dependency changed workflow template semantics');
        assert.equal(after.Type,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');
        assert.deepEqual(r.Scope,['Properties']);assert(!r.PolicyAction||r.PolicyAction==='Retain');assert.equal(r.Details?.length,1);
        const d=r.Details[0],t=d.Target;assert.equal(t?.Attribute,'Properties');assert.equal(t.Name,'Definition');assert.equal(t.RequiresRecreation,'Never');
        if(t.Path!==undefined)assert.equal(t.Path,'/Properties/Definition');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');
        assert.equal(d.CausingEntity,undefined);
        if(id==='AdaptiveControllerWorkflow'||
          (id==='ScientificV2FinalizerCompanion'&&projection.phase==='active-remaining-workflows')){
          if(id==='AdaptiveControllerWorkflow')
            assert(['active-validator','active-finalizer-after-validator','active-companion','active-registered-hosts','active-remaining-workflows'].includes(projection.phase));
          // The controller definition is literal JSONata text. A Ref/GetAtt
          // inside it could evaluate differently after the validator update.
          const hasIntrinsic=(value:any):boolean=>value!==null&&typeof value==='object'&&
            Object.entries(value).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child));
          assert(!hasIntrinsic(after.Properties.Definition),'passive definition has unresolved intrinsic');
          if(id==='AdaptiveControllerWorkflow')
            assert.deepEqual(after.Properties.RoleArn,{'Fn::GetAtt':['AdaptiveControllerWorkflowRole','Arn']});
          for(const contextKey of ['BeforeContext','AfterContext']){
            assert.equal(typeof r[contextKey],'string','passive context absent');
            const parsed=JSON.parse(r[contextKey]);
            assert.equal(parsed.Properties?.StateMachineName,after.Properties.StateMachineName);
          }
          const beforeContext=JSON.parse(r.BeforeContext),afterContext=JSON.parse(r.AfterContext);
          beforeContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
          afterContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
          assert.deepEqual(beforeContext,afterContext,'passive context changed outside Definition signature');
        }
        continue;
      }
      if(projection.added.includes(id)){
        assert.equal(r.Action,'Add');assert.equal(after.Type,'AWS::Lambda::Version');assert(!r.Replacement||r.Replacement==='False');
        assert.equal(after.DeletionPolicy,'Retain');assert.equal(after.UpdateReplacePolicy,'Retain');continue;
      }
      assert.equal(r.Action,'Modify');assert.deepEqual(r.Scope,['Properties']);assert(r.Details?.length);
      const replacing=replacements.includes(id);
      if(replacing){
        assert.equal(after.Type,'AWS::StepFunctions::StateMachineVersion');const machine=after.Properties.StateMachineArn?.Ref;
        assert.equal(after.Properties.Description,scientificWorkflowVersionDescriptionV2(machine,proposed.Resources[machine].Properties.Definition));
        const expectedVersion=structuredClone(old);expectedVersion.Properties.Description=after.Properties.Description;assert.deepEqual(after,expectedVersion);
        assert.equal(after.DeletionPolicy,'Retain');assert.equal(after.UpdateReplacePolicy,'Retain');
        assert(['True','Conditional'].includes(r.Replacement));if(r.PolicyAction!==undefined)assert.equal(r.PolicyAction,'ReplaceAndRetain');
      }else {assert(['AWS::Lambda::Function','AWS::StepFunctions::StateMachine','AWS::IAM::Role','AWS::IAM::ManagedPolicy'].includes(after.Type));assert.equal(r.Replacement,'False');
        assert(!r.PolicyAction||r.PolicyAction==='Retain');}
      const allowed=replacing?['Description','StateMachineRevisionId']:Object.keys(after.Properties).filter(k=>releaseHash(after.Properties[k])!==releaseHash(old.Properties[k]));
      for(const detail of r.Details){const t=detail.Target;assert.equal(t?.Attribute,'Properties');
        const passiveCompanionRoleArn=projection.phase==='active-companion'&&id==='ScientificV2FinalizerCompanion'&&t.Name==='RoleArn';
        if(passiveCompanionRoleArn){
          assert(companionRoleArnContext,'active companion RoleArn context absent');
          assert.equal(after.Type,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');
          assert.equal(t.RequiresRecreation,'Never');assert.equal(detail.Evaluation,'Dynamic');assert.equal(detail.ChangeSource,'ResourceAttribute');
          assert.equal(detail.CausingEntity,'ScientificV2FinalizerCompanionRole.Arn');continue;
        }
        assert(allowed.includes(t.Name),'unreviewed property: '+t.Name);
        assert(replacing?['Always','Conditionally'].includes(t.RequiresRecreation):t.RequiresRecreation==='Never');}
      if(replacing){const direct=r.Details.filter((d:any)=>d.Target?.Name==='Description');assert(direct.length>=1,'static version replacement trigger absent');
        for(const d of direct){assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);}}
    }
  }
  assert.deepEqual(core(standard),core(detailed),'two change-set views disagree');
  return {templateHash:releaseHash(proposed),effectsHash:releaseHash(upstreamReleaseEffects(projection)),reviewPassed:true,executeAuthorized:false};
}
