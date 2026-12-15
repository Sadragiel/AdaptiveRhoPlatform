import test from 'node:test';
import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseAdaptiveRegistryDeployment,registeredAdaptiveDispatch} from '../lib/adaptive-registered-hosts.js';
import {projectPilotWatchdogCutoverV2,projectPilotWatchdogBindingRecoveryV2,reviewPilotWatchdogCutoverV2} from '../lib/scientific-pilot-watchdog-cutover-v2.js';

const account='000000000000',oldImageDigest='sha256:'+'1'.repeat(64),targetImageDigest='sha256:'+'2'.repeat(64);
const uid='AdaptiveWatchdogCampaignVersion'+'a'.repeat(16),oldDependency='AdaptiveWatchdogRuntimeVersion'+'b'.repeat(16);
const arn='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-adaptive-watchdog:45';
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
function fixture(){
 const name='adaptive-rho-dev-execution-watchdog-tick',logicalFunction='AdaptiveWatchdogFunction';
 const version={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
  Properties:{FunctionName:{Ref:logicalFunction},Description:'Qualified v2-adaptive-e2e-20261204040000 watchdog host'}};
 const template={Resources:{AdaptiveWatchdogFunction:{Type:'AWS::Lambda::Function',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
  Properties:{FunctionName:'adaptive-rho-dev-adaptive-watchdog',PackageType:'Image',MemorySize:512,Timeout:55,ReservedConcurrentExecutions:1,
   Code:{ImageUri:account+'.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@'+oldImageDigest}}},
  [uid]:version,[oldDependency]:structuredClone(version),AdaptiveWatchdogRole:{Type:'AWS::IAM::Role'},
  WatchdogScheduleC50FCB48:{Type:'AWS::Events::Rule',DependsOn:['AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig'],
   Properties:{Name:name,State:'ENABLED',ScheduleExpression:'rate(1 minute)',
    Targets:[{Arn:arn,Id:'Target0',Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}]}},
  AdaptiveWatchdogSchedulePermission:{Type:'AWS::Lambda::Permission',DependsOn:[logicalFunction,oldDependency],
   Properties:{Action:'lambda:InvokeFunction',Principal:'events.amazonaws.com',FunctionName:arn,SourceAccount:account,
    SourceArn:'arn:aws:events:us-east-1:'+account+':rule/'+name}},
  AdaptiveWatchdogAsyncInvokeConfig:{Type:'AWS::Lambda::EventInvokeConfig',DependsOn:[oldDependency],
   Properties:{FunctionName:{Ref:logicalFunction},Qualifier:'45',MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60}}}};
 return {template,expectedTemplateHash:hash(template),account,campaignId:'v2-pilot-fixture',oldImageDigest,targetImageDigest,
  liveWatchdogArn:arn,oldVersionLogicalId:uid,oldVersionPhysicalArn:arn};
}

test('watchdog cutover reuses the physical version slot and binds all three consumers to one new version',()=>{
 const f=fixture(),r=projectPilotWatchdogCutoverV2(f),t=r.template.Resources;
 assert.equal(r.retainedPhysicalArn,arn);
 assert.deepEqual(r.added,[]);assert.deepEqual(r.removed,[]);
 assert.deepEqual(t[oldDependency],f.template.Resources[oldDependency]);
 assert.deepEqual(t.AdaptiveWatchdogRole,f.template.Resources.AdaptiveWatchdogRole);
 const expected={'Fn::GetAtt':[uid,'Version']};
 assert.deepEqual(t.AdaptiveWatchdogAsyncInvokeConfig.Properties.Qualifier,expected);
 assert.deepEqual(t.AdaptiveWatchdogAsyncInvokeConfig.DependsOn,[uid]);
 assert.deepEqual(t.AdaptiveWatchdogSchedulePermission.DependsOn,['AdaptiveWatchdogFunction',uid]);
 assert.deepEqual(t.AdaptiveWatchdogSchedulePermission.Properties.FunctionName,t.WatchdogScheduleC50FCB48.Properties.Targets[0].Arn);
 assert.deepEqual(t.WatchdogScheduleC50FCB48.Properties.Targets[0].Arn['Fn::Join'][1][1],expected);
});
test('watchdog cutover rejects schedule, retry, permission and physical-version drift',()=>{
 const mismatch=fixture();
 assert.throws(()=>projectPilotWatchdogCutoverV2({...mismatch,oldVersionPhysicalArn:arn.replace(':45',':44')}),/scheduled physical version/);
 for(const edit of [
  (f:ReturnType<typeof fixture>)=>{f.template.Resources.AdaptiveWatchdogAsyncInvokeConfig.Properties.MaximumRetryAttempts=1;},
  (f:ReturnType<typeof fixture>)=>{f.template.Resources.AdaptiveWatchdogSchedulePermission.Properties.FunctionName=arn.replace(':45',':44');},
  (f:ReturnType<typeof fixture>)=>{f.template.Resources.WatchdogScheduleC50FCB48.Properties.State='DISABLED';},
 ]){
  const f=fixture(); edit(f);
  assert.throws(()=>projectPilotWatchdogCutoverV2({...f,expectedTemplateHash:hash(f.template)}));
 }
});


test('watchdog change-set review checks both views and holds the retained version and the async change',()=>{
 const f=fixture(),projection=projectPilotWatchdogCutoverV2(f);
 const fields:Record<string,string>={AdaptiveWatchdogFunction:'Code',[uid]:'Description',WatchdogScheduleC50FCB48:'Targets',
  AdaptiveWatchdogSchedulePermission:'FunctionName',AdaptiveWatchdogAsyncInvokeConfig:'Qualifier'};
 const changes=projection.modified.map(id=>({Type:'Resource',ResourceChange:{
  LogicalResourceId:id,ResourceType:projection.template.Resources[id].Type,Action:'Modify',Scope:['Properties'],
  Replacement:[uid,'AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig'].includes(id)?'True':'False',
  PolicyAction:id===uid?'ReplaceAndRetain':'Retain',
  Details:[{Target:{Attribute:'Properties',Name:fields[id]}}]}}));
 const view={StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
  ChangeSetId:'fixture',StackId:'fixture-stack',Changes:changes};
 assert.equal(reviewPilotWatchdogCutoverV2(f.template,projection,view,view,projection.template).executeAuthorized,false);
 const missing=structuredClone(view);
 missing.Changes=missing.Changes.filter(entry=>entry.ResourceChange.LogicalResourceId!=='AdaptiveWatchdogAsyncInvokeConfig');
 assert.throws(()=>reviewPilotWatchdogCutoverV2(f.template,projection,view,missing,projection.template),/missing watchdog/);
 const deleting=structuredClone(view);
 deleting.Changes.find(entry=>entry.ResourceChange.LogicalResourceId===uid)!.ResourceChange.PolicyAction='ReplaceAndDelete';
 assert.throws(()=>reviewPilotWatchdogCutoverV2(f.template,projection,view,deleting,projection.template),/must be retained/);
});

test('watchdog recovery pins the scientific pilot and reaches only its absent binding',async()=>{
 const f=fixture(),oldParent='v2-adaptive-e2e-20261204040000',historicalChild='adaptive-e2e-20261204040000';
 const oldProfile={schemaVersion:'14B.adaptive-registry-deployment.2',
  parentCampaign:oldParent,adaptiveCampaign:historicalChild,
  runtime:{cluster:'arn:aws:ecs:us-east-1:'+account+':cluster/adaptive-rho-dev-execution',
   taskDefinition:'arn:aws:ecs:us-east-1:'+account+':task-definition/adaptive-rho-dev-adaptive-execution:1',
   imageDigest:oldImageDigest,codeRevision:'a'.repeat(40),workerDllSha256:oldImageDigest,
   taskRole:'arn:aws:iam::'+account+':role/adaptive-rho-dev-adaptive-worker',
   executionRole:'arn:aws:iam::'+account+':role/adaptive-rho-dev-adaptive-task-execution',
   subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',bucket:'adaptive-rho-dev-artifacts-'+account+'-us-east-1',
   taskSeconds:120,stopGraceSeconds:30},
  runtimeInventoryHash:oldImageDigest,validatorSourceHash:oldImageDigest,executionEnvironment:'aws',
  controller:{executionName:historicalChild},gateway:{roleId:'AROA'+'A'.repeat(17),urlDomain:'test.lambda-url.us-east-1.on.aws'}};
 const prior=projectPilotWatchdogCutoverV2(f).template;
 prior.Resources.AdaptiveWatchdogFunction.Properties.Environment={Variables:{
  ADAPTIVE_RHO_REGISTRY_PROFILE:JSON.stringify(oldProfile),ADAPTIVE_RHO_REGISTRY_PROFILE_HASH:hash(oldProfile)
 }};
 const input={template:prior,expectedTemplateHash:hash(prior),account,campaignId:f.campaignId,
  liveWatchdogArn:arn.replace(':45',':46'),versionLogicalId:uid,imageDigest:targetImageDigest,
  historicalCampaign:oldParent,historicalProfileHash:hash(oldProfile)};
 const repair=projectPilotWatchdogBindingRecoveryV2(input);
 assert.deepEqual(Object.keys(repair.template.Resources),Object.keys(prior.Resources));
 assert.deepEqual(repair.modified,['AdaptiveWatchdogFunction',uid]);
 const fields:Record<string,string>={AdaptiveWatchdogFunction:'Environment',[uid]:'Description',WatchdogScheduleC50FCB48:'Targets',
  AdaptiveWatchdogSchedulePermission:'FunctionName',AdaptiveWatchdogAsyncInvokeConfig:'Qualifier'};
 const changes=Object.keys(fields).map(id=>({Type:'Resource',ResourceChange:{
  LogicalResourceId:id,ResourceType:repair.template.Resources[id].Type,Action:'Modify',Scope:['Properties'],
  Replacement:[uid,'AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig'].includes(id)?'True':'False',
  PolicyAction:id===uid?'ReplaceAndRetain':'Retain',
  Details:[{Target:{Attribute:'Properties',Name:fields[id]}}]}}));
 const view={StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
  ChangeSetId:'fixture',StackId:'fixture-stack',Changes:changes};
 assert.equal(reviewPilotWatchdogCutoverV2(prior,repair,view,view,repair.template).executeAuthorized,false);
 assert.throws(()=>reviewPilotWatchdogCutoverV2(prior,repair,view,{...view,Changes:changes.slice(0,-1)},repair.template),
  /missing watchdog cutover effect/);
 for(const key of ['AdaptiveWatchdogRole','AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig','WatchdogScheduleC50FCB48'])
  assert.deepEqual(repair.template.Resources[key],prior.Resources[key]);
 assert.deepEqual(repair.template.Resources.AdaptiveWatchdogFunction.Properties.Code,prior.Resources.AdaptiveWatchdogFunction.Properties.Code);
 assert.throws(()=>projectPilotWatchdogBindingRecoveryV2({...input,historicalCampaign:'v2-adaptive-e2e-20261204050000'}));
 const retryCampaign='v2-pilot-adaptive-study-20261205';
 const retry=projectPilotWatchdogBindingRecoveryV2({
  ...input,template:repair.template,expectedTemplateHash:repair.afterTemplateHash,
  campaignId:retryCampaign,liveWatchdogArn:arn.replace(':45',':47'),
  historicalCampaign:f.campaignId,historicalProfileHash:repair.profileHash,
 });
 assert.equal(parseAdaptiveRegistryDeployment(retry.profileRaw,retry.profileHash).parentCampaign,retryCampaign);
 assert.deepEqual(retry.modified,repair.modified);
 for(const key of ['AdaptiveWatchdogRole','AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig','WatchdogScheduleC50FCB48'])
  assert.deepEqual(retry.template.Resources[key],repair.template.Resources[key]);
 assert.throws(()=>projectPilotWatchdogBindingRecoveryV2({
  ...input,template:repair.template,expectedTemplateHash:repair.afterTemplateHash,
  campaignId:retryCampaign,historicalCampaign:'v2-pilot-other',historicalProfileHash:repair.profileHash,
 }));
 const profile=parseAdaptiveRegistryDeployment(repair.profileRaw,repair.profileHash);
 let checked=0,effects=0,failRead=false;
 const dispatch=registeredAdaptiveDispatch('watchdog',profile,{
  async load(){assert.fail('watchdog must use the optional registry path');},
  async loadOptional(parent){
   assert.equal(parent,f.campaignId);
   checked++;
   if(failRead)throw Error('read denied');
   return null;
  }
 },async loaded=>{assert.equal(loaded,null);effects++;});
 const call=()=>dispatch({schemaVersion:'14B.adaptive-watchdog-request.1'},
  {invokedFunctionArn:arn.replace(':45',':47'),functionVersion:'47'},new AbortController().signal);
 await call();
 failRead=true;
 await assert.rejects(call(),(err:any)=>err.code==='REGISTERED_REGISTRY');
 assert.equal(checked,2);assert.equal(effects,1);
});
