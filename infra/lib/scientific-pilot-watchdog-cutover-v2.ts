import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveRegistryDeployment} from './adaptive-registered-hosts.js';
import {watchdogDiagnosticDependencies as dependencies} from './adaptive-watchdog-dispatch-diagnostic.js';

const logicalFunction='AdaptiveWatchdogFunction';
const digest=/^sha256:[a-f0-9]{64}$/;
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));

export interface PilotWatchdogCutoverInputV2 {
 template:any;
 expectedTemplateHash:string;
 account:string;
 campaignId:string;
 oldImageDigest:string;
 targetImageDigest:string;
 liveWatchdogArn:string;
 oldVersionLogicalId:string;
 oldVersionPhysicalArn:string;
}

/** Replace the current scheduled version in its existing logical slot. The
 * former physical version is retained. All three consumers use the same
 * CloudFormation Version, without guessing the next integer qualifier. */
export function projectPilotWatchdogCutoverV2(input:PilotWatchdogCutoverInputV2){
 const {template,expectedTemplateHash,account,campaignId,oldImageDigest,targetImageDigest,
  liveWatchdogArn,oldVersionLogicalId,oldVersionPhysicalArn}=input;
 assert.equal(hash(template),expectedTemplateHash,'watchdog baseline template drift');
 assert.match(account,/^[0-9]{12}$/);
 assert.match(campaignId,/^v2-pilot-[A-Za-z0-9._-]+$/);
 assert.match(oldImageDigest,digest);assert.match(targetImageDigest,digest);
 assert.notEqual(oldImageDigest,targetImageDigest);
 assert.match(liveWatchdogArn,new RegExp('^arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]{0,8}$'));
 assert.equal(oldVersionPhysicalArn,liveWatchdogArn,'selected Lambda version is not the scheduled physical version');
 assert.match(oldVersionLogicalId,/^AdaptiveWatchdogCampaignVersion[a-f0-9]{16}$/);
 const qualifier=liveWatchdogArn.split(':').at(-1)!;
 const resources=template.Resources,fn=resources[logicalFunction],previousVersion=resources[oldVersionLogicalId];
 const uri=(image:string)=>account+'.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@'+image;
 assert.equal(fn?.Type,'AWS::Lambda::Function');
 assert.equal(fn.DeletionPolicy,'Retain');assert.equal(fn.UpdateReplacePolicy,'Retain');
 assert.equal(fn.Properties.FunctionName,'adaptive-rho-dev-adaptive-watchdog');
 assert.equal(fn.Properties.PackageType,'Image');assert.equal(fn.Properties.MemorySize,512);
 assert.equal(fn.Properties.Timeout,55);assert.equal(fn.Properties.ReservedConcurrentExecutions,1);
 assert.deepEqual(fn.Properties.Code,{ImageUri:uri(oldImageDigest)});
 assert.equal(previousVersion?.Type,'AWS::Lambda::Version');
 assert.equal(previousVersion.DeletionPolicy,'Retain');assert.equal(previousVersion.UpdateReplacePolicy,'Retain');
 assert.deepEqual(Object.keys(previousVersion.Properties).sort(),['Description','FunctionName']);
 assert.deepEqual(previousVersion.Properties.FunctionName,{Ref:logicalFunction});
 assert.match(previousVersion.Properties.Description,/^Qualified v2-[A-Za-z0-9._-]+ watchdog host$/);

 const {rule:ruleId,permission:permissionId,config:configId}=dependencies;
 const rule=resources[ruleId],permission=resources[permissionId],config=resources[configId];
 const ruleName='adaptive-rho-dev-execution-watchdog-tick';
 assert.equal(rule?.Type,'AWS::Events::Rule');assert.equal(rule.Properties.Name,ruleName);
 assert.equal(rule.Properties.State,'ENABLED');assert.equal(rule.Properties.ScheduleExpression,'rate(1 minute)');
 assert.deepEqual(rule.Properties.Targets,[{Arn:liveWatchdogArn,Id:'Target0',
  Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}]);
 assert(rule.DependsOn?.includes(permissionId)&&rule.DependsOn?.includes(configId),'watchdog schedule dependency drift');
 assert.equal(permission?.Type,'AWS::Lambda::Permission');
 assert.deepEqual(permission.Properties,{Action:'lambda:InvokeFunction',Principal:'events.amazonaws.com',
  FunctionName:liveWatchdogArn,SourceAccount:account,SourceArn:'arn:aws:events:us-east-1:'+account+':rule/'+ruleName});
 assert.equal(config?.Type,'AWS::Lambda::EventInvokeConfig');
 assert.deepEqual(config.Properties,{FunctionName:{Ref:logicalFunction},Qualifier:qualifier,MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60});
 assert(Array.isArray(config.DependsOn)&&config.DependsOn.length===1);
 const oldDependency=config.DependsOn[0];
 assert.equal(resources[oldDependency]?.Type,'AWS::Lambda::Version');
 assert.deepEqual(resources[oldDependency].Properties.FunctionName,{Ref:logicalFunction});
 assert.deepEqual(permission.DependsOn,[logicalFunction,oldDependency]);
 const next=structuredClone(template),r=next.Resources;
 const versionRef={'Fn::GetAtt':[oldVersionLogicalId,'Version']};
 const qualifiedArn={'Fn::Join':[':',[{'Fn::GetAtt':[logicalFunction,'Arn']},versionRef]]};
 r[logicalFunction].Properties.Code={ImageUri:uri(targetImageDigest)};
 r[oldVersionLogicalId].Properties.Description='Qualified '+campaignId+' watchdog host '+targetImageDigest.slice(7,19);
 r[ruleId].Properties.Targets[0].Arn=qualifiedArn;
 r[permissionId].DependsOn=[logicalFunction,oldVersionLogicalId];
 r[permissionId].Properties.FunctionName=qualifiedArn;
 r[configId].DependsOn=[oldVersionLogicalId];
 r[configId].Properties.Qualifier=versionRef;
 const modified=[logicalFunction,oldVersionLogicalId,ruleId,permissionId,configId];
 assert.deepEqual(Object.keys(r).sort(),Object.keys(resources).sort());
 assert.deepEqual(Object.keys(resources).filter(id=>hash(resources[id])!==hash(r[id])).sort(),[...modified].sort());
 return {template:next,afterTemplateHash:hash(next),modified,added:[] as string[],removed:[] as string[],
  retainedVersionLogicalId:oldVersionLogicalId,retainedPhysicalArn:oldVersionPhysicalArn,
  formerScheduleDependency:oldDependency,deployAuthorized:false as const};
}



/** Renew the scientific pilot's scheduled watchdog after a proven prior-campaign
 * binding mismatch. Reuse the qualified image and existing logical resources. */
export function projectPilotWatchdogBindingRecoveryV2(input:{
 template:any;expectedTemplateHash:string;account:string;campaignId:string;
 liveWatchdogArn:string;versionLogicalId:string;imageDigest:string;
 historicalCampaign:string;historicalProfileHash:string;
}){
 const {template,expectedTemplateHash,account,campaignId,liveWatchdogArn,versionLogicalId,imageDigest,
  historicalCampaign,historicalProfileHash}=input;
 assert.equal(hash(template),expectedTemplateHash);
 assert.match(account,/^\d{12}$/);assert.match(campaignId,/^v2-pilot-[A-Za-z0-9._-]+$/);
 const priorPilot=/^v2-pilot-[A-Za-z0-9._-]+$/.test(historicalCampaign);
 assert(priorPilot||/^v2-adaptive-e2e-[0-9]{14}$/.test(historicalCampaign),'invalid previous watchdog campaign');
 assert.notEqual(historicalCampaign,campaignId,'watchdog must move to a new pilot');
 assert.match(imageDigest,digest);assert.match(historicalProfileHash,digest);
 assert.match(versionLogicalId,/^AdaptiveWatchdogCampaignVersion[a-f0-9]{16}$/);
 assert.match(liveWatchdogArn,new RegExp('^arn:aws:lambda:us-east-1:'+account+
  ':function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]{0,8}$'));
 const next=structuredClone(template),r=next.Resources;
 const fn=r[logicalFunction],slot=r[versionLogicalId];
 assert.equal(fn.Type,'AWS::Lambda::Function');
 assert.equal(fn.Properties.FunctionName,'adaptive-rho-dev-adaptive-watchdog');
 assert.deepEqual(fn.Properties.Code,{ImageUri:account+'.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@'+imageDigest});
 assert.equal(fn.Properties.ReservedConcurrentExecutions,1);assert.equal(fn.Properties.MemorySize,512);assert.equal(fn.Properties.Timeout,55);
 assert.equal(slot.Type,'AWS::Lambda::Version');assert.equal(slot.DeletionPolicy,'Retain');assert.equal(slot.UpdateReplacePolicy,'Retain');
 const currentDescription=priorPilot
  ?'Qualified '+historicalCampaign+' watchdog host '+historicalProfileHash.slice(7,19)
  :'Qualified '+campaignId+' watchdog host '+imageDigest.slice(7,19);
 assert.deepEqual(slot.Properties,{FunctionName:{Ref:logicalFunction},Description:currentDescription});
 const {rule,permission,config}=dependencies;
 const versionRef={'Fn::GetAtt':[versionLogicalId,'Version']};
 const qualifiedArn={'Fn::Join':[':',[{'Fn::GetAtt':[logicalFunction,'Arn']},versionRef]]};
 assert.deepEqual(r[rule].Properties.Targets,[{Arn:qualifiedArn,Id:'Target0',
  Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}]);
 assert.equal(r[rule].Properties.State,'ENABLED');assert.equal(r[rule].Properties.ScheduleExpression,'rate(1 minute)');
 assert.deepEqual(r[permission].Properties.FunctionName,qualifiedArn);
 assert.deepEqual(r[permission].DependsOn,[logicalFunction,versionLogicalId]);
 assert.deepEqual(r[config].DependsOn,[versionLogicalId]);
 assert.deepEqual(r[config].Properties,{FunctionName:{Ref:logicalFunction},Qualifier:versionRef,MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60});
 const variables=fn.Properties.Environment.Variables;
 assert.equal(variables.ADAPTIVE_RHO_REGISTRY_PROFILE_HASH,historicalProfileHash);
 const original=parseAdaptiveRegistryDeployment(variables.ADAPTIVE_RHO_REGISTRY_PROFILE,historicalProfileHash);
 assert.equal(original.schemaVersion,'14B.adaptive-registry-deployment.2');
 assert.equal(original.parentCampaign,historicalCampaign);
 const adaptiveCampaign=campaignId.replace(/^v2-pilot-/,'adaptive-pilot-');
 const profile={...original,parentCampaign:campaignId,adaptiveCampaign,controller:{executionName:adaptiveCampaign}};
 const profileRaw=JSON.stringify(profile),profileHash=hash(profile);
 assert.deepEqual(parseAdaptiveRegistryDeployment(profileRaw,profileHash),profile);
 variables.ADAPTIVE_RHO_REGISTRY_PROFILE=profileRaw;
 variables.ADAPTIVE_RHO_REGISTRY_PROFILE_HASH=profileHash;
 slot.Properties.Description='Qualified '+campaignId+' watchdog host '+profileHash.slice(7,19);
 const modified=[logicalFunction,versionLogicalId];
 assert.deepEqual(Object.keys(r).filter(id=>hash(r[id])!==hash(template.Resources[id])).sort(),[...modified].sort());
 return {template:next,afterTemplateHash:hash(next),modified,added:[] as string[],removed:[] as string[],
  retainedVersionLogicalId:versionLogicalId,retainedPhysicalArn:liveWatchdogArn,formerScheduleDependency:versionLogicalId,
  functionProperty:'Environment' as const,profileRaw,profileHash,deployAuthorized:false as const};
}

/** Check retained replacement and the exact target before execution. A layout
 * still needs real CloudFormation views; this reviewer never executes them. */
export function reviewPilotWatchdogCutoverV2(before:any,projection:ReturnType<typeof projectPilotWatchdogCutoverV2>|ReturnType<typeof projectPilotWatchdogBindingRecoveryV2>,
 standard:any,detailed:any,proposed:any){
 assert.deepEqual(proposed,projection.template);
 assert.equal(hash(proposed),projection.afterTemplateHash);
 assert(standard.ChangeSetId&&standard.StackId);
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);
 assert.equal(standard.StackId,detailed.StackId);
 const {rule,permission,config,workflows,passivePermission}=dependencies;
 const version=projection.retainedVersionLogicalId;
 const primaryProperties:Record<string,string>={[logicalFunction]:'functionProperty' in projection?projection.functionProperty:'Code',[version]:'Description',
  [rule]:'Targets',[permission]:'FunctionName',[config]:'Qualifier'};
 for(const view of [standard,detailed]){
  assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');
  assert.equal(view.Status,'CREATE_COMPLETE');
  assert.equal(view.ExecutionStatus,'AVAILABLE');
  assert(!view.NextToken&&!view.IncludeNestedStacks);
  assert(Array.isArray(view.Changes));
  const primary:string[]=[],seen=new Set<string>();
  for(const change of view.Changes){
   assert.equal(change.Type,'Resource');
   const r=change.ResourceChange,id=r?.LogicalResourceId;
   assert(typeof id==='string'&&!seen.has(id),'duplicate watchdog change-set effect');
   seen.add(id);
   assert.equal(r.Action,'Modify');
   assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);
   assert.deepEqual(r.Scope,['Properties']);
   assert.equal(r.ResourceType,proposed.Resources[id]?.Type);
   assert(r.Details?.length>0);
   if(Object.hasOwn(primaryProperties,id)){
    primary.push(id);
    assert(r.Details.every((detail:any)=>detail.Target?.Attribute==='Properties'&&detail.Target?.Name===primaryProperties[id]));
    if(id===version){
     assert.equal(r.Replacement,'True');
     assert.equal(r.PolicyAction,'ReplaceAndRetain','old watchdog version must be retained');
    }else if(id===permission||id===config)assert(['True','Conditional'].includes(r.Replacement));
    else assert.equal(r.Replacement,'False');
   }else{
    assert(workflows.includes(id as typeof workflows[number])||id===passivePermission,'unreviewed watchdog change-set effect');
    assert.deepEqual(proposed.Resources[id],before.Resources[id]);
    const property=id===passivePermission?'SourceArn':'Definition';
    assert(r.Details.every((detail:any)=>detail.Target?.Attribute==='Properties'&&detail.Target?.Name===property));
    if(id!==passivePermission){
     assert.equal(r.Replacement,'False');
     assert(r.Details.every((d:any)=>d.Target.RequiresRecreation==='Never'&&d.ChangeSource==='DirectModification'&&
      d.Evaluation==='Static'&&d.CausingEntity===undefined));
    }
   }
  }
  assert.deepEqual(primary.sort(),Object.keys(primaryProperties).sort(),'missing watchdog cutover effect');
 }
 return {templateHash:projection.afterTemplateHash,standardHash:hash(standard),detailedHash:hash(detailed),executeAuthorized:false as const};
}
