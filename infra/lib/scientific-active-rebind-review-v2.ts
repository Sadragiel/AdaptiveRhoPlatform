/** Review-only bridge from the active-baseline projections to the existing
 * strict scientific CloudFormation reviewer. It never creates or executes a
 * change set and cannot turn an offline projection into deployment authority. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {reviewScientificUpstreamRelease} from './scientific-upstream-release-review.js';
import {scientificWorkerIamLogicalIds} from './scientific-worker-iam-renewal.js';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const functionId=(kind:string)=>`ScientificV2${kind}Function`;
type ActivePhase='active-validator'|'active-finalizer'|'active-finalizer-after-validator'|'active-companion'|'active-registered-hosts'|'active-workflows'|'active-remaining-workflows';

export function reviewActiveScientificRebindChangeSet(
  before:any, projection:any, phase:ActivePhase, standard:any, detailed:any, proposed:any,
){
  assert.equal(hash(before),projection.beforeTemplateHash,'active baseline template changed');
  assert.equal(hash(projection.template),projection.afterTemplateHash,'active projection template changed');
  assert.equal(projection.deployable,false);assert.equal(projection.deploymentAuthorized,false);
  const scopes:{[P in ActivePhase]:{modified:string[];addedKind:'Lambda'|'Workflow'}}={
    'active-validator':{modified:[functionId('Validator')],addedKind:'Lambda'},
    'active-finalizer':{modified:[functionId('Validator'),functionId('Finalizer')],addedKind:'Lambda'},
    'active-finalizer-after-validator':{modified:[functionId('Finalizer')],addedKind:'Lambda'},
    'active-companion':{modified:['ScientificV2FinalizerCompanion'],addedKind:'Workflow'},
    'active-registered-hosts':{modified:['Controller','Observer','Dispatcher'].map(functionId),addedKind:'Lambda'},
    'active-workflows':{modified:['ScientificV2FinalizerCompanion','ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'],addedKind:'Workflow'},
    'active-remaining-workflows':{modified:['ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'],addedKind:'Workflow'},
  };
  const scope=scopes[phase];assert(scope,'unknown active scientific phase');
  const modified=projection.modifiedFunctionLogicalIds??projection.modifiedWorkflowLogicalIds??
    (projection.modifiedFunctionLogicalId?[projection.modifiedFunctionLogicalId]:undefined);
  const added=projection.addedVersionLogicalIds??
    (projection.addedVersionLogicalId?[projection.addedVersionLogicalId]:undefined);
  assert(Array.isArray(modified),'missing active modified resource set');
  const retained=projection.retainedVersionReplacementLogicalIds;
  const runtimeIam:string[]=projection.modifiedRuntimeIamLogicalIds??[];
  const runtimeIamNoops:string[]=projection.runtimeIamNoopLogicalIds??[];
  assert(runtimeIamNoops.every(id=>runtimeIam.includes(id)),'runtime IAM no-op outside approved renewal set');
  const effectiveRuntimeIam=runtimeIam.filter(id=>!runtimeIamNoops.includes(id));
  const expectedRuntimeIam=['ScientificV2DispatcherRole','ScientificV2ObserverRole','ScientificV2ObserverWorkflowRole',
    'ScientificV2LaunchWorkflowRole','ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'];
  if(runtimeIam.length){
    const companionIam=['ScientificV2FinalizerCompanionRole'];
    const finalizerIam=['ScientificV2FinalizerRole'];
    const validatorIam=['ScientificV2ValidatorRole'];
    assert(['active-validator','active-finalizer','active-registered-hosts','active-companion','active-finalizer-after-validator'].includes(phase),'runtime IAM changed outside approved stage');
    const expected=phase==='active-validator'||phase==='active-finalizer'?validatorIam:phase==='active-companion'?companionIam:phase==='active-finalizer-after-validator'?finalizerIam:projection.workerRuntimeIamLogicalIds?
      [...expectedRuntimeIam,...scientificWorkerIamLogicalIds]:expectedRuntimeIam;
    assert.deepEqual([...runtimeIam].sort(),[...expected].sort(),'partial runtime IAM renewal');
    if(projection.workerRuntimeIamLogicalIds)
      assert.deepEqual([...projection.workerRuntimeIamLogicalIds].sort(),[...scientificWorkerIamLogicalIds].sort(),
        'partial worker runtime IAM renewal');
  }
  const renewedCode:string[]=projection.renewedCodeLogicalIds??[];
  assert.equal(new Set(renewedCode).size,renewedCode.length,'duplicate renewed-code resource');
  if(renewedCode.length){
    assert.equal(phase,'active-registered-hosts','renewed code outside registered-host stage');
    const collectorRepair=projection.codeRenewalMode==='pilot-collector-repair';
    if(collectorRepair){
      const controller=functionId('Controller');
      const campaign=(template:any)=>JSON.parse(template.Resources[controller].Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE).campaignId;
      const source=campaign(before),target=campaign(projection.template);
      assert(source.startsWith('v2-pilot-')&&target.startsWith('v2-pilot-')&&source!==target);
    }
    const expected=collectorRepair?[functionId('Controller'),functionId('Observer')]:scope.modified;
    assert.deepEqual([...renewedCode].sort(),[...expected].sort(),'partial registered-host code renewal');
  }
  const finalizerZip=projection.finalizerZipReceipt;
  if(finalizerZip){
    assert.equal(phase,'active-finalizer-after-validator','finalizer ZIP outside finalizer stage');
    assert.match(finalizerZip.sha256,/^sha256:[a-f0-9]{64}$/);assert.equal(finalizerZip.key,`scientific-v2/finalizer/${finalizerZip.sha256.slice(7)}.zip`);
    assert.match(finalizerZip.versionId,/^[A-Za-z0-9._-]+$/);
  }
  assert.deepEqual([...modified].sort(),[...scope.modified].sort(),'active modified resource set changed');
  const oldResources=before?.Resources,nextResources=projection.template?.Resources;
  assert(oldResources&&nextResources,'active template resources missing');
  const addedIds=scope.addedKind==='Lambda'?(Array.isArray(added)?added:Object.values(added??{})):[];
  assert.deepEqual(Object.keys(nextResources).sort(),[...Object.keys(oldResources),...addedIds].sort(),
    'active resource inventory changed');
  assert.deepEqual(Object.keys(projection.template).sort(),Object.keys(before).sort(),
    'active template fields changed');
  for(const key of Object.keys(before))if(key!=='Resources')
    assert.deepEqual(projection.template[key],before[key],`active template field changed: ${key}`);
  const workflowPhase=scope.addedKind==='Workflow';
  const allowedPropertyNames=(id:string)=>workflowPhase?['Definition']:
    id===functionId('Validator')?['Code','Environment']:
    id===functionId('Finalizer')?(finalizerZip?['Code','Environment']:['Environment']):
    id===functionId('Controller')||renewedCode.includes(id)?['Code','Environment']:['Environment'];
  for(const [id,oldResource]of Object.entries(oldResources)){
    const nextResource=nextResources[id];assert(nextResource,`removed active resource: ${id}`);
    if(!scope.modified.includes(id)&&!effectiveRuntimeIam.includes(id)&&!(workflowPhase&&retained?.includes(id))){
      assert.deepEqual(nextResource,oldResource,`unreviewed active resource change: ${id}`);continue;
    }
    const expected=structuredClone(oldResource) as any;
    if(effectiveRuntimeIam.includes(id)){
      assert(['AWS::IAM::Role','AWS::IAM::ManagedPolicy'].includes(nextResource.Type),`invalid runtime IAM type: ${id}`);
      if(nextResource.Type==='AWS::IAM::Role')expected.Properties.Policies=nextResource.Properties.Policies;
      else expected.Properties.PolicyDocument=nextResource.Properties.PolicyDocument;
    }else if(workflowPhase&&retained?.includes(id))
      expected.Properties.Description=nextResource.Properties.Description;
    else{
      for(const property of allowedPropertyNames(id))expected.Properties[property]=nextResource.Properties[property];
      if(workflowPhase)expected.DependsOn=nextResource.DependsOn;
    }
    assert.deepEqual(nextResource,expected,`unreviewed active property change: ${id}`);
  }
  if(scope.addedKind==='Lambda'){
    const ids=addedIds;
    assert.equal(ids.length,scope.modified.length,'incomplete qualified Lambda version set');
    assert.equal(new Set(ids).size,ids.length,'duplicate qualified Lambda version');
    assert.deepEqual(retained,undefined,'unexpected workflow replacement');
    const refs:string[]=[];
    for(const id of ids){
      const resource=projection.template.Resources[id];
      assert.equal(resource?.Type,'AWS::Lambda::Version');
      assert.equal(resource.DeletionPolicy,'Retain');assert.equal(resource.UpdateReplacePolicy,'Retain');
      const ref=resource.Properties?.FunctionName?.Ref;
      assert(scope.modified.includes(ref),`unrelated qualified Lambda version: ${id}`);refs.push(ref);
      if(phase==='active-registered-hosts'){
        const key=nextResources[ref].Properties?.Code?.S3Key,match=/\/([a-f0-9]{64})\.zip$/.exec(key??'');
        assert(match,`registered-host code key is not digest-pinned: ${ref}`);
        assert.equal(resource.Properties?.CodeSha256,Buffer.from(match[1],'hex').toString('base64'),
          `registered-host version digest mismatch: ${ref}`);
        if(renewedCode.includes(ref))assert.notDeepEqual(nextResources[ref].Properties.Code,oldResources[ref].Properties.Code,
          `registered-host code did not renew: ${ref}`);
      }
      if(phase==='active-finalizer-after-validator'&&finalizerZip){
        const code=nextResources[ref].Properties?.Code;assert.equal(code?.S3Bucket,oldResources[ref].Properties?.Code?.S3Bucket);
        assert.equal(code?.S3Key,finalizerZip.key);assert.equal(code?.S3ObjectVersion,finalizerZip.versionId);
        assert.equal(resource.Properties?.CodeSha256,Buffer.from(finalizerZip.sha256.slice(7),'hex').toString('base64'));
      }
    }
    assert.deepEqual(refs.sort(),[...scope.modified].sort(),'qualified Lambda versions do not cover changed functions');
    let standardView=standard,detailedView=detailed;
    const passiveRuntimeRole=phase==='active-validator'&&effectiveRuntimeIam.includes('ScientificV2ValidatorRole')?
      {functionLogicalId:'ScientificV2ValidatorFunction',roleLogicalId:'ScientificV2ValidatorRole',roleName:'adaptive-rho-dev-scientific-validator',mutableContext:['Code','Environment']}:
      phase==='active-finalizer-after-validator'&&effectiveRuntimeIam.includes('ScientificV2FinalizerRole')?
        {functionLogicalId:'ScientificV2FinalizerFunction',roleLogicalId:'ScientificV2FinalizerRole',roleName:'adaptive-rho-dev-scientific-finalizer',mutableContext:finalizerZip?['Code','Environment']:['Environment']}:
        undefined;
    if(passiveRuntimeRole){
      const {functionLogicalId,roleLogicalId,roleName,mutableContext}=passiveRuntimeRole;
      assert.deepEqual(oldResources[functionLogicalId].Properties.Role,nextResources[functionLogicalId].Properties.Role,
        'runtime function role binding changed');
      assert.deepEqual(nextResources[functionLogicalId].Properties.Role,{'Fn::GetAtt':[roleLogicalId,'Arn']},
        'runtime function role dependency changed');
      const clean=(view:any,expectedRoleDetails:number)=>{const copy=structuredClone(view),rows=copy.Changes.filter((x:any)=>x.ResourceChange?.LogicalResourceId===functionLogicalId);
        assert.equal(rows.length,1,'missing runtime function effect');const resource=rows[0].ResourceChange;
        assert.equal(resource.ResourceType,'AWS::Lambda::Function');assert.equal(resource.Action,'Modify');assert.equal(resource.Replacement,'False');
        const roleDetails=(resource.Details??[]).filter((d:any)=>d.Target?.Name==='Role');assert.equal(roleDetails.length,expectedRoleDetails,'unexpected runtime Role dependency orientation');
        for(const detail of roleDetails){assert.equal(detail.Target?.Attribute,'Properties');assert.equal(detail.Target?.RequiresRecreation,'Never');
          assert.equal(detail.Evaluation,'Dynamic');assert.equal(detail.ChangeSource,'ResourceAttribute');assert.equal(detail.CausingEntity,`${roleLogicalId}.Arn`);}
        if(resource.BeforeContext!==undefined||resource.AfterContext!==undefined){assert.equal(typeof resource.BeforeContext,'string');assert.equal(typeof resource.AfterContext,'string');
          const oldContext=JSON.parse(resource.BeforeContext),newContext=JSON.parse(resource.AfterContext);assert.equal(oldContext.Properties?.Role,newContext.Properties?.Role);
          assert.equal(oldContext.Properties.Role.replace(/^[^:]*:aws:iam::[0-9]{12}:role\//,''),roleName);
          const withoutApproved=(context:any)=>{const cloned=structuredClone(context);for(const property of mutableContext)delete cloned.Properties[property];return cloned;};
          assert.deepEqual(withoutApproved(newContext),withoutApproved(oldContext),'runtime context changed outside approved properties');}
        resource.Details=(resource.Details??[]).filter((d:any)=>!roleDetails.includes(d));return copy;};
      const standardRoleDetails=standard.Changes.flatMap((x:any)=>x.ResourceChange?.LogicalResourceId===functionLogicalId?
        (x.ResourceChange.Details??[]).filter((d:any)=>d.Target?.Name==='Role'):[]).length;
      assert([0,1].includes(standardRoleDetails),'duplicate runtime Role dependency');
      standardView=clean(standard,standardRoleDetails);detailedView=clean(detailed,0);
    }
    return reviewScientificUpstreamRelease(before,{phase,template:projection.template,added:ids,
      modified:[...scope.modified,...effectiveRuntimeIam],removed:[]},standardView,detailedView,proposed);
  }
  assert.equal(added,undefined,'unexpected Lambda version addition');
  assert.deepEqual([...retained].sort(),scope.modified.map(id=>`${id}Version`).sort(),
    'incomplete retained workflow-version replacements');
  return reviewScientificUpstreamRelease(before,{phase,template:projection.template,added:[],
    modified:[...scope.modified,...effectiveRuntimeIam],removed:[],retainedVersionReplacements:retained},standard,detailed,proposed);
}

/** ControlPlane parent is outside the scientific ExecutionPlane reviewer. */
export function reviewActiveParentRebindChangeSet(before:any,projection:any,standard:any,detailed:any,proposed:any){
  assert.equal(hash(before),projection.beforeTemplateHash,'parent baseline template changed');
  assert.equal(hash(projection.template),projection.afterTemplateHash,'parent projection changed');
  assert.equal(projection.deployable,false);assert.equal(projection.deploymentAuthorized,false);
  assert.deepEqual(projection.modifiedLogicalIds,
    ['ScientificV2Workflow80641A01','ScientificV2RoleDefaultPolicy9858D04E']);
  assert.equal(projection.dispatcherReferences,4);
  assert.deepEqual(Object.keys(projection.template).sort(),Object.keys(before).sort());
  assert.deepEqual(Object.keys(projection.template.Resources).sort(),Object.keys(before.Resources).sort());
  for(const key of Object.keys(before))if(key!=='Resources')assert.deepEqual(projection.template[key],before[key]);
  for(const [id,resource]of Object.entries(before.Resources)){
    const after=projection.template.Resources[id];
    if(!projection.modifiedLogicalIds.includes(id))assert.deepEqual(after,resource,`unreviewed parent resource: ${id}`);
    else{
      const expected=structuredClone(resource) as any;
      if(id==='ScientificV2Workflow80641A01')expected.Properties.DefinitionString=after.Properties.DefinitionString;
      else expected.Properties.PolicyDocument=after.Properties.PolicyDocument;
      assert.deepEqual(after,expected,`unreviewed parent property: ${id}`);
    }
  }
  assert.deepEqual(proposed,projection.template,'unreviewed parent template');
  for(const view of [standard,detailed]){
    assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ControlPlane');
    assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
    assert(!view.NextToken&&!view.IncludeNestedStacks);assert(Array.isArray(view.Changes));
    assert.deepEqual(view.Changes.map((change:any)=>change.ResourceChange?.LogicalResourceId).sort(),
      [...projection.modifiedLogicalIds].sort(),'unexpected parent change-set resource');
    for(const change of view.Changes){
      assert.equal(change.Type,'Resource');const r=change.ResourceChange,id=r.LogicalResourceId;
      assert.equal(r.ResourceType,projection.template.Resources[id].Type);
      assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');
      assert.deepEqual(r.Scope,['Properties']);assert(!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);
      assert(!r.PolicyAction||r.PolicyAction==='Retain');assert(r.Details?.length);
      const property=id==='ScientificV2Workflow80641A01'?'DefinitionString':'PolicyDocument';
      for(const d of r.Details){
        assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target?.Name,property);
        assert.equal(d.Target?.RequiresRecreation,'Never');
        assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');
        assert.equal(d.CausingEntity,undefined);
      }
    }
  }
  assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert(standard.ChangeSetId);
  assert.equal(standard.StackId,detailed.StackId);assert(standard.StackId);
  const effects=(view:any)=>view.Changes.map((change:any)=>{
    const r=change.ResourceChange;return [r.LogicalResourceId,r.ResourceType,r.Action,r.Replacement,
      [...new Set(r.Details.map((d:any)=>d.Target?.Name))].sort()];
  }).sort((a:any,b:any)=>a[0].localeCompare(b[0]));
  assert.deepEqual(effects(standard),effects(detailed),'parent change-set views disagree');
  return {templateHash:hash(proposed),reviewPassed:true,executeAuthorized:false};
}
