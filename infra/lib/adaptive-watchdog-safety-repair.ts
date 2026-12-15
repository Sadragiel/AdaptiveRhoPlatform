/** Pure active-baseline watchdog safety repair. No SDK, publication, funding,
 * registration or workflow authority. The caller must separately prove that
 * the adaptive runtime registry is absent before changing the scheduled
 * version. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const digest=(value:string)=>{assert.match(value,/^sha256:[a-f0-9]{64}$/);return value;};
const passiveWorkflowIds=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const;
const passiveSchedulePermissionId='WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1';

export function patchAdaptiveWatchdogSafetyRepair(
  baseline:any,baselineHash:string,account:string,runtimeVersionId:string,
  oldImage:string,newImage:string,
){
  assert.equal(hash(baseline),baselineHash);assert.match(account,/^[0-9]{12}$/);
  digest(oldImage);digest(newImage);assert.notEqual(oldImage,newImage);
  assert.match(runtimeVersionId,/^AdaptiveWatchdogRuntimeVersion[a-f0-9]{16}$/);
  const r=baseline?.Resources;assert(r&&!r.AdaptiveWatchdogAsyncInvokeConfig);
  const fn=r.AdaptiveWatchdogFunction,version=r[runtimeVersionId],permission=r.AdaptiveWatchdogSchedulePermission,
    rule=r.WatchdogScheduleC50FCB48;
  const oldArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-watchdog:2`;
  assert.equal(fn.Type,'AWS::Lambda::Function');assert.equal(fn.DeletionPolicy,'Retain');assert.equal(fn.UpdateReplacePolicy,'Retain');
  assert.equal(fn.Properties.FunctionName,'adaptive-rho-dev-adaptive-watchdog');assert.equal(fn.Properties.ReservedConcurrentExecutions,1);
  assert.deepEqual(fn.Properties.Code,{ImageUri:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${oldImage}`});
  assert.equal(version.Type,'AWS::Lambda::Version');assert.equal(version.DeletionPolicy,'Retain');assert.equal(version.UpdateReplacePolicy,'Retain');
  assert.deepEqual(version.Properties.FunctionName,{Ref:'AdaptiveWatchdogFunction'});
  assert.deepEqual(permission,{Type:'AWS::Lambda::Permission',DependsOn:['AdaptiveWatchdogFunction'],Properties:{Action:'lambda:InvokeFunction',
    Principal:'events.amazonaws.com',FunctionName:oldArn,SourceAccount:account,
    SourceArn:`arn:aws:events:us-east-1:${account}:rule/adaptive-rho-dev-execution-watchdog-tick`}});
  assert.equal(rule.Type,'AWS::Events::Rule');assert.equal(rule.Properties.Name,'adaptive-rho-dev-execution-watchdog-tick');
  assert.equal(rule.Properties.State,'ENABLED');assert.equal(rule.Properties.ScheduleExpression,'rate(1 minute)');
  assert.deepEqual(rule.Properties.Targets,[{Arn:oldArn,Id:'Target0',Input:JSON.stringify({schemaVersion:'14B.adaptive-watchdog-request.1'}),RetryPolicy:{MaximumRetryAttempts:0}}]);
  for(const id of passiveWorkflowIds)assert(baseline.Resources[id]?.Type==='AWS::StepFunctions::StateMachine');
  const next=structuredClone(baseline),nr=next.Resources,
    qualified={'Fn::Join':[':',[{'Fn::GetAtt':['AdaptiveWatchdogFunction','Arn']},{'Fn::GetAtt':[runtimeVersionId,'Version']}]]};
  nr.AdaptiveWatchdogFunction.Properties.Code={ImageUri:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${newImage}`};
  nr[runtimeVersionId].Properties.Description=`Watchdog safety repair ${newImage.slice(7,19)}`;
  nr.AdaptiveWatchdogSchedulePermission.DependsOn=['AdaptiveWatchdogFunction',runtimeVersionId];
  nr.AdaptiveWatchdogSchedulePermission.Properties.FunctionName=qualified;
  nr.AdaptiveWatchdogAsyncInvokeConfig={Type:'AWS::Lambda::EventInvokeConfig',DependsOn:[runtimeVersionId],Properties:{
    FunctionName:{Ref:'AdaptiveWatchdogFunction'},Qualifier:{'Fn::GetAtt':[runtimeVersionId,'Version']},MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60}};
  nr.WatchdogScheduleC50FCB48.Properties.Targets=[{Arn:qualified,Id:'Target0',Input:JSON.stringify({schemaVersion:'14B.adaptive-watchdog-request.1'}),RetryPolicy:{MaximumRetryAttempts:0}}];
  nr.WatchdogScheduleC50FCB48.DependsOn=[...new Set([...(nr.WatchdogScheduleC50FCB48.DependsOn??[]),'AdaptiveWatchdogSchedulePermission',
    'AdaptiveWatchdogRole','AdaptiveWatchdogFunction','AdaptiveWatchdogAsyncInvokeConfig'])];
  const modified=['AdaptiveWatchdogFunction',runtimeVersionId,'AdaptiveWatchdogSchedulePermission','WatchdogScheduleC50FCB48'];
  return {template:next,baselineHash,templateHash:hash(next),added:['AdaptiveWatchdogAsyncInvokeConfig'],modified,removed:[],runtimeVersionId,
    oldImage,newImage,scheduledWatchdogInvocations:true,registryAbsenceRequired:true,executeAuthorized:false,operatorAuthorized:false};
}

export function reviewAdaptiveWatchdogSafetyRepair(
  stack:string,before:any,projection:ReturnType<typeof patchAdaptiveWatchdogSafetyRepair>,standard:any,detailed:any,proposed:any,
){
  assert.deepEqual(proposed,projection.template);assert.deepEqual(projection.removed,[]);
  assert.equal(hash(proposed),projection.templateHash);assert(standard.ChangeSetId&&standard.StackId);
  assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
  const primary=[...projection.added,...projection.modified].sort(),sets:string[][]=[],permissionSets:boolean[]=[];
  for(const view of [standard,detailed]){
    assert.equal(view.StackName,stack);assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
    assert(!view.NextToken&&!view.IncludeNestedStacks);const seen=new Set<string>();
    for(const entry of view.Changes){assert.equal(entry.Type,'Resource');const c=entry.ResourceChange,id=c.LogicalResourceId,target=proposed.Resources[id];
      assert(target&&!seen.has(id));seen.add(id);assert.equal(c.ResourceType,target.Type);assert(!c.ModuleInfo);
      if(id==='AdaptiveWatchdogAsyncInvokeConfig'){assert.equal(c.Action,'Add');assert(!c.Replacement||c.Replacement==='False');continue;}
      if(passiveWorkflowIds.includes(id as any)){assert.deepEqual(target,before.Resources[id]);assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'False');
        assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details?.length,1);const d=c.Details[0];assert.equal(d.Target?.Attribute,'Properties');
        assert.equal(d.Target?.Name,'Definition');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Static');
        assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);continue;}
      if(id===passiveSchedulePermissionId){assert.equal(target.Type,'AWS::Lambda::Permission');assert.deepEqual(target,before.Resources[id]);
        assert.deepEqual(target,{Type:'AWS::Lambda::Permission',Properties:{Action:'lambda:InvokeFunction',FunctionName:{'Fn::GetAtt':['Watchdog5D8A444B','Arn']},
          Principal:'events.amazonaws.com',SourceArn:{'Fn::GetAtt':['WatchdogScheduleC50FCB48','Arn']}}});
        assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'Conditional');assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details?.length,1);
        const d=c.Details[0];assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target?.Name,'SourceArn');assert.equal(d.Target?.RequiresRecreation,'Always');
        assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,'WatchdogScheduleC50FCB48.Arn');continue;}
      assert(projection.modified.includes(id),'unreviewed watchdog safety effect: '+id);assert.equal(c.Action,'Modify');assert.deepEqual(c.Scope,['Properties']);
      assert(c.Details?.length>0);const allowed=id==='AdaptiveWatchdogFunction'?['Code']:id===projection.runtimeVersionId?['Description']:
        id==='AdaptiveWatchdogSchedulePermission'?['FunctionName']:['Targets'];
      for(const d of c.Details){assert.equal(d.Target?.Attribute,'Properties');assert(allowed.includes(d.Target?.Name));}
      if(id===projection.runtimeVersionId){assert.equal(target.DeletionPolicy,'Retain');assert.equal(target.UpdateReplacePolicy,'Retain');
        assert(['True','Conditional'].includes(c.Replacement));assert(!c.PolicyAction||c.PolicyAction==='ReplaceAndRetain');}
      else if(id==='AdaptiveWatchdogSchedulePermission')assert(['True','Conditional'].includes(c.Replacement));
      else assert.equal(c.Replacement,'False');
    }
    assert.deepEqual([...seen].filter(id=>!passiveWorkflowIds.includes(id as any)&&id!==passiveSchedulePermissionId).sort(),primary);
    sets.push([...seen].filter(id=>passiveWorkflowIds.includes(id as any)).sort());
    permissionSets.push(seen.has(passiveSchedulePermissionId));
  }
  const passive=[...passiveWorkflowIds].sort();assert(sets.every(set=>set.length===0||JSON.stringify(set)===JSON.stringify(passive)),'partial passive workflow set');
  assert.deepEqual(permissionSets,[true,false],'unexpected passive schedule permission view orientation');
  return {reviewPassed:true,templateHash:projection.templateHash,executeAuthorized:false,operatorAuthorized:false};
}
