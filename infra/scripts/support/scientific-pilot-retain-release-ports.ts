/** Scope the existing durable CFN transaction to the first pilot stage.
 * Permission and finance checks remain independent external observations. */
import assert from 'node:assert/strict';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {assertResearchFastPathTemplateQuota,retainedScientificVersionFunctionName}
 from '../../lib/research-fast-path-template-quota.js';
import {reviewScientificPilotRetainViewsV2,verifyScientificPilotRetainedCodeV2,type planScientificPilotRetainV2}
 from '../../lib/scientific-pilot-retain-compaction-v2.js';
import {createAdaptiveCfnReleasePorts,type ReleaseCfnDependencies,type ReleaseInventory,type ReleaseAwsCall}
 from './adaptive-release-cfn-transport.js';

type Candidate=ReturnType<typeof planScientificPilotRetainV2>['removals'][number]&{codeSha256:string};
type Dependencies=Pick<ReleaseCfnDependencies<'pilot-retain'>,'call'|'now'|'permissions'|'save'>;
const stack='AdaptiveRhoPlatform-dev-ExecutionPlane';

export interface PilotRetainReleaseInputV2 {
 account:string;
 before:any;
 control:any;
 beforeInventory:ReleaseInventory;
 controlInventory:ReleaseInventory;
 retained:readonly Candidate[];
 /** The hashes come from the exact live definitions in the Retain review. */
 runtimeReferences:readonly {arn:string;definitionHash:string}[];
 watchdogArn:string;
 /** The independent frozen quote, authority and limit bundle used by the
  * permissions callback must be bound to the same phase plan. */
 financialBoundaryHash:string;
}

export function composeScientificPilotRetainReleaseV2(raw:PilotRetainReleaseInputV2){
 const input=structuredClone(raw);
 const {account,before,control,retained,beforeInventory}=input;
 assert.match(account,/^[0-9]{12}$/);assert.match(input.financialBoundaryHash,/^sha256:[a-f0-9]{64}$/);
 assert.equal(assertResearchFastPathTemplateQuota(before),500);
 assert.equal(assertResearchFastPathTemplateQuota(control),97);
 assert.equal(retained.length,5);
 assert.equal(new Set(retained.map(row=>row.logicalId)).size,5);
 assert.equal(new Set(retained.map(row=>row.arn)).size,5);
 const expectedWorkflowNames=['scientific-v2','scientific-observer','scientific-launch','scientific-finalizer-companion','adaptive-controller'];
 assert.deepEqual(input.runtimeReferences.map(r=>r.arn).sort(),
  expectedWorkflowNames.map(name=>'arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-'+name).sort());
 for(const reference of input.runtimeReferences)assert.match(reference.definitionHash,/^sha256:[a-f0-9]{64}$/);
 assert.match(input.watchdogArn,new RegExp('^arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]*$'));
 const target=structuredClone(before);
 for(const row of retained){
  const name=retainedScientificVersionFunctionName(row.logicalId);
  assert.match(row.arn,new RegExp('^arn:aws:lambda:us-east-1:'+account+':function:'+name+':[1-9][0-9]*$'));
  assert.equal(row.policyAction,'Retain');
  const logical=before.Resources[row.logicalId];
  assert.equal(logical?.Type,'AWS::Lambda::Version');
  assert.equal(logical.DeletionPolicy,'Retain');assert.equal(logical.UpdateReplacePolicy,'Retain');
  assert.deepEqual(beforeInventory[row.logicalId],{type:logical.Type,physicalId:row.arn});
  assert.equal(releaseHash(logical),row.resourceHash);
  assert.equal(row.expectedCodeSha256,logical.Properties?.CodeSha256);
  if(row.expectedCodeSha256!==undefined)assert.equal(row.codeSha256,row.expectedCodeSha256);
  const checked=structuredClone(before);
  delete checked.Resources[row.logicalId];
  const refs=JSON.stringify([checked,control]);
  assert(!refs.includes(row.logicalId),'Retain candidate is referenced by a live template');
  const escaped=row.arn.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
  assert(!new RegExp(escaped+'(?![0-9])').test(refs),'Retain candidate ARN appears in a live template');
  delete target.Resources[row.logicalId];
 }
 assert.equal(assertResearchFastPathTemplateQuota(target),495);
 const effects={added:[] as string[],modified:[] as string[],removed:retained.map(row=>row.logicalId).sort()};
 return {input,target,effects,projection:{afterHash:releaseHash(target),removals:[...retained]},
  inputHash:releaseHash(input),reviewedEffectsHash:releaseHash(effects),launchAuthorized:false as const};
}

export function createScientificPilotRetainPortsV2(plan:ReleaseTransactionPlan<'pilot-retain'>,raw:PilotRetainReleaseInputV2,d:Dependencies){
 const {input,target,effects,projection}=composeScientificPilotRetainReleaseV2(raw);
 assert.equal(plan.phase,'pilot-retain');assert.equal(plan.stack,stack);
 async function physical(call:ReleaseAwsCall){
  const receipts=[];
  for(const row of input.retained){
   const result=await call('lambda:get-function',{FunctionName:row.arn});
   const cfg=result.Configuration;
   assert.equal(cfg?.FunctionArn,row.arn,'retained physical version changed');
   assert.equal(cfg.CodeSha256,row.codeSha256,'retained physical version code changed');
   receipts.push({arn:cfg.FunctionArn,codeSha256:cfg.CodeSha256,version:cfg.Version});
  }
  return verifyScientificPilotRetainedCodeV2(projection,receipts);
 }
  let liveDefinitions=new Map<string,unknown>();
 async function references(call:ReleaseAwsCall){
  const observed=new Map<string,unknown>();
  const records=[];
  for(const reference of input.runtimeReferences){
   const actual=await call('stepfunctions:describe-state-machine',{stateMachineArn:reference.arn});
   assert.equal(actual.stateMachineArn,reference.arn);
   assert.equal(actual.status,'ACTIVE');
   const definition=JSON.parse(actual.definition);
   assert.equal(releaseHash(definition),reference.definitionHash,'workflow binding changed since Retain review');
   records.push(reference);
   observed.set(reference.arn,definition);
  }
  const targets=await call('events:list-targets-by-rule',{Rule:'adaptive-rho-dev-execution-watchdog-tick',Limit:100});
  assert(!targets.NextToken);
  assert.deepEqual(targets.Targets?.map((target:any)=>target.Arn),[input.watchdogArn]);
  liveDefinitions=observed;
  return {records,watchdogArn:input.watchdogArn};
 }
 function review(standard:any,detailed:any,proposed:any){
  const passiveIds=new Set(['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow']);
  const seen=new Set<string>(),removals=[];
  assert.equal(detailed.ChangeSetId,standard.ChangeSetId);
  assert.equal(detailed.StackId,standard.StackId);
  for(const entry of detailed.Changes){
   const row=entry.ResourceChange,id=row.LogicalResourceId;
   if(row.Action==='Remove'){removals.push(entry);continue;}
   assert(passiveIds.has(id)&&!seen.has(id),'unexpected Retain change-set effect');
   seen.add(id);
   const before=input.before.Resources[id],expected=input.beforeInventory[id];
   assert.equal(entry.Type,'Resource');
   assert.equal(row.ResourceType,'AWS::StepFunctions::StateMachine');
   assert.equal(row.PhysicalResourceId,expected?.physicalId);
   assert.equal(row.Action,'Modify');
   assert.equal(row.Replacement,'False');
   assert.equal(row.PolicyAction,undefined);
   assert.deepEqual(row.Scope,['Properties']);
   assert.deepEqual(proposed.Resources[id],before);
   assert.deepEqual(liveDefinitions.get(expected.physicalId),before.Properties.Definition);
   assert.equal(row.Details?.length,1);
   const detail=row.Details[0],target=detail.Target;
   assert.equal(detail.ChangeSource,'DirectModification');
   assert.equal(detail.Evaluation,'Static');
   assert.equal(detail.CausingEntity,undefined);
   assert.equal(target.Attribute,'Properties');
   assert.equal(target.Name,'Definition');
   assert.equal(target.Path,'/Properties/Definition');
   assert.equal(target.RequiresRecreation,'Never');
   assert.equal(target.AttributeChangeType,'Modify');
   for(const value of [target.BeforeValue,target.AfterValue])
    assert.match(value,/^[(]Truncated-Signature[)]:[a-f0-9]{64}$/);
  }
  reviewScientificPilotRetainViewsV2(projection,standard.ChangeSetId,proposed,standard,{...detailed,Changes:removals});
 }
 return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.control,after:target,
  beforeInventory:input.beforeInventory,otherInventory:input.controlInventory,input,effects},{
  ...d,
  async inspectResources(_inventory,call){await references(call);await physical(call);},
  review,
  async readback(inventory,call){
   for(const row of input.retained)assert.equal(inventory[row.logicalId],undefined);
   return {qualified:await references(call),retained:await physical(call)};
  }
 });
}
