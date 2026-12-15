/** Exact IAM mutation scope plus a bounded list of possible intrinsic-dependent
 * no-op updates. Optional retained revisions never authorize logical changes. */
import assert from 'node:assert/strict';
import {releaseHash} from './adaptive-release-transaction.js';
export interface IamReleaseDependencies {equivalent:Record<string,string[]>;optionalRetainedReplacements:string[]}
export interface IamReleaseReviewOptions {additionalPassiveWorkflowIds?:readonly string[]}
const defaultPassiveWorkflowIds=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const;
export function upstreamIamDependentEffects(before:any,modified:string[]):IamReleaseDependencies{
  const equivalent:Record<string,string[]>={},roles=new Set(modified.filter(id=>before.Resources[id].Type==='AWS::IAM::Role'));
  // The controller role owns the two modified managed policies. Neither its
  // ARN nor its attachment list changes; its function may get an equivalent update.
  if(modified.includes('ScientificV2ControllerPolicyA'))roles.add('ScientificV2ControllerRole');
  for(const [id,r] of Object.entries<any>(before.Resources)){
    const property=r.Type==='AWS::Lambda::Function'?'Role':r.Type==='AWS::StepFunctions::StateMachine'?'RoleArn':r.Type==='AWS::ECS::TaskDefinition'?'TaskRoleArn':undefined;
    if(property&&roles.has(r.Properties[property]?.['Fn::GetAtt']?.[0]))equivalent[id]=[property];
  }
  const optionalRetainedReplacements:string[]=[];
  for(const [id,r] of Object.entries<any>(before.Resources))if(r.Type==='AWS::StepFunctions::StateMachineVersion'&&equivalent[r.Properties.StateMachineArn?.Ref]){
    assert.equal(r.DeletionPolicy,'Retain');assert.equal(r.UpdateReplacePolicy,'Retain');equivalent[id]=['StateMachineRevisionId'];optionalRetainedReplacements.push(id);}
  for(const [id] of Object.entries(equivalent))if(before.Resources[id].Type==='AWS::ECS::TaskDefinition'){
    assert.equal(before.Resources[id].DeletionPolicy,'Retain');assert.equal(before.Resources[id].UpdateReplacePolicy,'Retain');optionalRetainedReplacements.push(id);}
  return {equivalent,optionalRetainedReplacements};
}
export function reviewUpstreamIamRelease(before:any,projection:{template:any;added:string[];modified:string[];removed:string[]},effects:IamReleaseDependencies,standard:any,detailed:any,proposed:any,options:IamReleaseReviewOptions={}){
  const additional=[...(options.additionalPassiveWorkflowIds??[])];
  assert(additional.length===0||releaseHash(additional)===releaseHash(['AdaptiveControllerWorkflow']),
    'unsupported additional passive workflow set');
  const passiveWorkflowDefinitions=new Set([...defaultPassiveWorkflowIds,...additional]);
  assert.deepEqual(proposed,projection.template);assert.deepEqual(projection.added,[]);assert.deepEqual(projection.removed,[]);
  assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert(standard.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);assert(standard.StackId);
  const core=(v:any)=>v.Changes.filter((x:any)=>projection.modified.includes(x.ResourceChange.LogicalResourceId)).map((x:any)=>{const r=x.ResourceChange;return [r.LogicalResourceId,r.ResourceType,r.Action,r.Replacement??'False',r.Scope??[],r.PolicyAction??''];}).sort((a:any,b:any)=>a[0].localeCompare(b[0])),
    allDependencies=Object.keys(effects.equivalent).sort(),standardDependencies=(additional.length?
      [...passiveWorkflowDefinitions]:allDependencies.filter(id=>passiveWorkflowDefinitions.has(id))).sort();
  for(const view of [standard,detailed]){
    assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
    assert(!view.NextToken&&!view.IncludeNestedStacks);assert(Array.isArray(view.Changes));const seen=new Set<string>();
    for(const x of view.Changes){assert.equal(x.Type,'Resource');const r=x.ResourceChange,id=r.LogicalResourceId,after=proposed.Resources[id],old=before.Resources[id];
      assert(after&&old);assert(!seen.has(id));seen.add(id);assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);
      assert.equal(r.Action,'Modify');assert.equal(r.ResourceType,after.Type);assert.deepEqual(r.Scope,['Properties']);assert(r.Details?.length);
      const changed=projection.modified.includes(id),optional=effects.optionalRetainedReplacements.includes(id);
      const passiveDefinition=!changed&&passiveWorkflowDefinitions.has(id)&&after.Type==='AWS::StepFunctions::StateMachine';
      const allowed=changed?(after.Type==='AWS::IAM::Role'?['Policies']:['PolicyDocument']):[
        ...(effects.equivalent[id]??[]),...(passiveDefinition?['Definition']:[])];assert(allowed.length,'unreviewed dependent resource: '+id);
      if(changed)assert(['AWS::IAM::Role','AWS::IAM::ManagedPolicy'].includes(after.Type));else assert.deepEqual(after,old);
      if(optional){assert(['False','True','Conditional'].includes(r.Replacement));assert.equal(after.DeletionPolicy,'Retain');assert.equal(after.UpdateReplacePolicy,'Retain');
        if(r.PolicyAction)assert(['Retain','ReplaceAndRetain'].includes(r.PolicyAction));
        if(r.Replacement!=='False'&&r.PolicyAction)assert.equal(r.PolicyAction,'ReplaceAndRetain');
      }else {assert.equal(r.Replacement,'False');assert(!r.PolicyAction||r.PolicyAction==='Retain');}
      for(const detail of r.Details){const t=detail.Target;assert.equal(t?.Attribute,'Properties');assert(allowed.includes(t.Name),'unreviewed dependent property');
        assert(optional?['Never','Always','Conditionally'].includes(t.RequiresRecreation):t.RequiresRecreation==='Never');
        if(t.Name==='Definition'){assert(passiveDefinition,'workflow Definition is not a passive dependency');if(t.Path!==undefined)assert.equal(t.Path,'/Properties/Definition');
          assert.equal(detail.Evaluation,'Static');assert.equal(detail.ChangeSource,'DirectModification');assert.equal(detail.CausingEntity,undefined);}}
      if(passiveDefinition){assert.equal(r.Details.length,1,'passive workflow has multiple effects');
        if(additional.includes(id)){
          assert.equal(id,'AdaptiveControllerWorkflow');
          assert.deepEqual(after.Properties.RoleArn,{'Fn::GetAtt':['AdaptiveControllerWorkflowRole','Arn']});
          const hasIntrinsic=(value:any):boolean=>value!==null&&typeof value==='object'&&
            Object.entries(value).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child));
          assert(!hasIntrinsic(after.Properties.Definition),'passive controller definition has unresolved intrinsic');
          for(const contextKey of ['BeforeContext','AfterContext'])assert.equal(typeof r[contextKey],'string','passive controller context absent');
          const beforeContext=JSON.parse(r.BeforeContext),afterContext=JSON.parse(r.AfterContext);
          beforeContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
          afterContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
          assert.deepEqual(beforeContext,afterContext,'passive controller context changed outside Definition signature');}}
    }
    for(const id of projection.modified)assert(seen.has(id),'missing IAM mutation: '+id);
  }
  assert.deepEqual(core(standard),core(detailed),'two views disagree');
  // Live CloudFormation evidence (2026-09-27) proved one additional exact
  // representation: the expanded view can omit ControllerFunction while still
  // reporting every other deterministic dependency. Do not generalize this to
  // arbitrary partial sets; only this named omission is accepted.
  assert(allDependencies.includes('ScientificV2ControllerFunction'),'controller dependency model changed');
  const observedExpandedDependencies=allDependencies.filter(id=>id!=='ScientificV2ControllerFunction'),
    dependencyIds=(view:any)=>view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId)
      .filter((id:string)=>!projection.modified.includes(id)).sort(),a=dependencyIds(standard),b=dependencyIds(detailed),
    same=(x:string[],y:string[])=>releaseHash(x)===releaseHash(y),empty=a.length===0&&b.length===0,
    expanded=(x:string[])=>same(x,allDependencies)||same(x,observedExpandedDependencies),
    exactOrientations=(expanded(a)&&same(b,standardDependencies))||(expanded(b)&&same(a,standardDependencies));
  assert(empty||exactOrientations,'incompatible two-view dependency sets');
  return {reviewPassed:true,templateHash:releaseHash(proposed),executeAuthorized:false};
}
