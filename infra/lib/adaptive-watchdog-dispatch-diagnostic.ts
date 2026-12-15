/** Narrow watchdog diagnostic update. It changes only the registered-host
 * image and retained Lambda version so the already-redacted dispatch stage can
 * be identified. Schedule, concurrency, IAM and workload semantics are fixed. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

const digest=(v:string)=>{assert.match(v,/^sha256:[a-f0-9]{64}$/);return v;};
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
export const watchdogDiagnosticDependencies={
 permission:'AdaptiveWatchdogSchedulePermission',config:'AdaptiveWatchdogAsyncInvokeConfig',rule:'WatchdogScheduleC50FCB48',
 passivePermission:'WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1',
 workflows:['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const,
};
function patchAdaptiveWatchdogImage(baseline:any,baselineHash:string,account:string,versionId:string,oldImage:string,newImage:string,expectedDescription:RegExp,nextDescription:string){
 assert.equal(hash(baseline),baselineHash);assert.match(account,/^[0-9]{12}$/);digest(oldImage);digest(newImage);assert.notEqual(oldImage,newImage);
 assert.match(versionId,/^AdaptiveWatchdogRuntimeVersion[a-f0-9]{16}$/);const r=baseline?.Resources,fn=r?.AdaptiveWatchdogFunction,version=r?.[versionId];assert(r&&fn&&version);
 assert.equal(fn.Type,'AWS::Lambda::Function');assert.equal(fn.DeletionPolicy,'Retain');assert.equal(fn.UpdateReplacePolicy,'Retain');
 assert.equal(fn.Properties.FunctionName,'adaptive-rho-dev-adaptive-watchdog');assert.equal(fn.Properties.ReservedConcurrentExecutions,1);
 assert.deepEqual(fn.Properties.Code,{ImageUri:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${oldImage}`});
 assert.equal(version.Type,'AWS::Lambda::Version');assert.equal(version.DeletionPolicy,'Retain');assert.equal(version.UpdateReplacePolicy,'Retain');
 assert.deepEqual(version.Properties.FunctionName,{Ref:'AdaptiveWatchdogFunction'});assert.match(version.Properties.Description,expectedDescription);
 const qualified={'Fn::Join':[':',[{'Fn::GetAtt':['AdaptiveWatchdogFunction','Arn']},{'Fn::GetAtt':[versionId,'Version']}]]},d=watchdogDiagnosticDependencies;
 assert.deepEqual(r[d.permission],{Type:'AWS::Lambda::Permission',DependsOn:['AdaptiveWatchdogFunction',versionId],Properties:{Action:'lambda:InvokeFunction',Principal:'events.amazonaws.com',FunctionName:qualified,SourceAccount:account,SourceArn:`arn:aws:events:us-east-1:${account}:rule/adaptive-rho-dev-execution-watchdog-tick`}});
 assert.deepEqual(r[d.config],{Type:'AWS::Lambda::EventInvokeConfig',DependsOn:[versionId],Properties:{FunctionName:{Ref:'AdaptiveWatchdogFunction'},Qualifier:{'Fn::GetAtt':[versionId,'Version']},MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60}});
 const rule=r[d.rule];assert.equal(rule.Type,'AWS::Events::Rule');assert.equal(rule.Properties.Name,'adaptive-rho-dev-execution-watchdog-tick');assert.equal(rule.Properties.State,'ENABLED');assert.equal(rule.Properties.ScheduleExpression,'rate(1 minute)');
 assert.deepEqual(rule.Properties.Targets,[{Arn:qualified,Id:'Target0',Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}]);
 for(const id of d.workflows)assert.equal(r[id]?.Type,'AWS::StepFunctions::StateMachine');
 const next=structuredClone(baseline);next.Resources.AdaptiveWatchdogFunction.Properties.Code={ImageUri:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${newImage}`};
 next.Resources[versionId].Properties.Description=nextDescription;
 return{template:next,baselineHash,templateHash:hash(next),oldImage,newImage,versionId,modified:['AdaptiveWatchdogFunction',versionId],added:[],removed:[],executeAuthorized:false,operatorAuthorized:false};
}

export function patchAdaptiveWatchdogDispatchDiagnostic(baseline:any,baselineHash:string,account:string,versionId:string,oldImage:string,newImage:string){
 return patchAdaptiveWatchdogImage(baseline,baselineHash,account,versionId,oldImage,newImage,/^Watchdog safety repair [a-f0-9]{12}$/,`Watchdog dispatch diagnostic ${newImage.slice(7,19)}`);
}

/** Recovery after the installed diagnostic proved that esbuild-renamed SDK
 * constructors made the name-based guard reject an allowed command locally. */
export function patchAdaptiveWatchdogCommandIdentityRepair(baseline:any,baselineHash:string,account:string,versionId:string,oldImage:string,newImage:string){
 return patchAdaptiveWatchdogImage(baseline,baselineHash,account,versionId,oldImage,newImage,/^Watchdog dispatch diagnostic [a-f0-9]{12}$/,`Watchdog command identity repair ${newImage.slice(7,19)}`);
}

export function reviewAdaptiveWatchdogDispatchDiagnostic(stack:string,before:any,projection:ReturnType<typeof patchAdaptiveWatchdogDispatchDiagnostic>,standard:any,detailed:any,proposed:any){
 assert.deepEqual(proposed,projection.template);assert.equal(hash(proposed),projection.templateHash);assert.deepEqual(projection.added,[]);assert.deepEqual(projection.removed,[]);
 const d=watchdogDiagnosticDependencies,dependencyIds=[d.permission,d.config,d.rule,d.passivePermission,...d.workflows],seenDependencies=new Set<string>();
 for(const view of [standard,detailed]){assert.equal(view.StackName,stack);assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');assert(!view.NextToken&&!view.IncludeNestedStacks);const primary=new Set<string>();
  for(const entry of view.Changes){assert.equal(entry.Type,'Resource');const c=entry.ResourceChange,id=c.LogicalResourceId,target=proposed.Resources[id];assert(target);assert.equal(c.ResourceType,target.Type);assert.equal(c.Action,'Modify');assert.deepEqual(c.Scope,['Properties']);assert(c.Details?.length>0);
   if(projection.modified.includes(id)){primary.add(id);const property=id==='AdaptiveWatchdogFunction'?'Code':'Description';assert(c.Details.every((x:any)=>x.Target?.Attribute==='Properties'&&x.Target?.Name===property));
    if(id===projection.versionId){assert(['True','Conditional'].includes(c.Replacement));assert(!c.PolicyAction||c.PolicyAction==='ReplaceAndRetain');}else assert.equal(c.Replacement,'False');continue;}
   assert(dependencyIds.includes(id),'unreviewed watchdog diagnostic dependency: '+id);assert.deepEqual(target,before.Resources[id]);seenDependencies.add(id);
   const property=d.workflows.includes(id as any)?'Definition':id===d.permission?'FunctionName':id===d.config?'Qualifier':id===d.rule?'Targets':'SourceArn';
   assert(c.Details.every((x:any)=>x.Target?.Attribute==='Properties'&&x.Target?.Name===property));
   if(d.workflows.includes(id as any)){assert.equal(c.Replacement,'False');assert(c.Details.every((x:any)=>x.Target?.RequiresRecreation==='Never'&&x.Evaluation==='Static'&&x.ChangeSource==='DirectModification'&&x.CausingEntity===undefined));}
  }
  assert.deepEqual([...primary].sort(),[...projection.modified].sort());
 }
 assert(seenDependencies.size>0);return{reviewPassed:true,templateHash:projection.templateHash,reviewedEffectsHash:contentHash(Buffer.from(JSON.stringify([...seenDependencies].sort()))),executeAuthorized:false,operatorAuthorized:false};
}
