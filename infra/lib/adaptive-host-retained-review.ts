import assert from 'node:assert/strict';
import {adaptiveConfiguredHostIds} from './adaptive-host-release-template.js';
const workflows=['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion'];
/** Only the user-approved retained-host scope. This gate is separate from the
 * original strict14 gate. Unknown changes/physical replacements fail closed. */
export function reviewAdaptiveRetainedViews(standard:any,detailed:any,target:any){
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
 const seen=new Set<string>();
 for(const [view,cs] of [['standard',standard],['detailed',detailed]]as const){
  assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);assert(!cs.IncludeNestedStacks);
  const changes=cs.Changes.map((x:any)=>x.ResourceChange),ids=changes.map((c:any)=>c.LogicalResourceId);
  assert.equal(new Set(ids).size,ids.length);assert(ids.includes('AdaptiveGatewayFunction'));assert(ids.includes('AdaptiveGatewayUrl'));
  assert.deepEqual(changes.filter((c:any)=>c.Action==='Add').map((c:any)=>c.LogicalResourceId).sort(),[...adaptiveConfiguredHostIds].sort());
  for(const c of changes){const id=c.LogicalResourceId;seen.add(id);
   assert.equal(c.ResourceType,target.Resources[id]?.Type,'unknown resource');assert(!c.ModuleInfo);assert(!c.ChangeSetId);
   if(adaptiveConfiguredHostIds.includes(id)){assert.equal(c.Action,'Add');assert(!c.Replacement||c.Replacement==='False');continue;}
   assert.equal(c.Action,'Modify');assert(c.Details?.length>0);assert(!c.PolicyAction||!['Delete','ReplaceAndDelete','ReplaceAndSnapshot','Snapshot'].includes(c.PolicyAction));
   if(id==='AdaptiveGatewayFunction'){
    assert.equal(c.Replacement,'False');assert.deepEqual(c.Scope,['Properties']);
    assert.deepEqual([...new Set(c.Details.map((d:any)=>d.Target.Name))].sort(),['Code','Environment']);
    for(const d of c.Details){assert.equal(d.Target.Attribute,'Properties');assert.equal(d.Target.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');}
   }else if(id==='AdaptiveGatewayUrl'){
    assert(['False','Conditional'].includes(c.Replacement));assert(c.Scope.every((s:string)=>['Properties','DeletionPolicy','UpdateReplacePolicy'].includes(s)));
    assert.equal(target.Resources[id].DeletionPolicy,'Retain');assert.equal(target.Resources[id].UpdateReplacePolicy,'Retain');
    for(const d of c.Details){
     if(['DeletionPolicy','UpdateReplacePolicy'].includes(d.Target.Attribute)){
      assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.Evaluation,'Static');
      if(d.Target.AfterValue!==undefined)assert.equal(d.Target.AfterValue,'Retain');
     }else{assert.equal(d.Target.Attribute,'Properties');assert.equal(d.Target.Name,'TargetFunctionArn');assert.equal(d.Target.RequiresRecreation,'Always');
      assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,'AdaptiveGatewayFunction.Arn');}
    }
   }else if(id==='AdaptiveWorkerTask'){
    assert.equal(c.Replacement,'Conditional');assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details.length,1);
    const d=c.Details[0];assert.equal(d.Target.Attribute,'Properties');assert.equal(d.Target.Name,'ContainerDefinitions');assert.equal(d.Target.RequiresRecreation,'Always');
    assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,'AdaptiveGatewayUrl.FunctionUrl');
    assert.equal(target.Resources[id].DeletionPolicy,'Retain');assert.equal(target.Resources[id].UpdateReplacePolicy,'Retain');
   }else if(workflows.includes(id)){
    assert.equal(c.Replacement,'False');assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details.length,1);
    const d=c.Details[0];assert.equal(d.Target.Attribute,'Properties');assert.equal(d.Target.Name,'Definition');assert.equal(d.Target.RequiresRecreation,'Never');
    assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');
   }else assert.fail('unapproved existing resource: '+id);
  }
  // Full templates/live ASL must be compared by the caller, not inferred from
  // opaque truncated signatures in property-level context.
  assert(changes.length>=15&&changes.length<=18,view+' change inventory');
 }
 return {uniqueResourceIds:[...seen].sort(),conditionalEffectsExplicitlyAccepted:true,launchAuthorized:false};
}
