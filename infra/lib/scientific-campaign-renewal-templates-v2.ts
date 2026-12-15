/** OFFLINE composer. Returned templates require real publication receipts,
 * fresh live baseline/version checks, explicit IAM/deployment approval and
 * reviewed change sets. This module performs no AWS operations. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import {scientificObservationPoliciesV2} from './scientific-observation-policies-v2.js';
import {scientificCompletionPinsV2} from './scientific-completion-pins-v2.js';
import {scientificLaunchPoliciesV2,launchingDispatcherUpdateV2,checkLaunchCodeV2,type LaunchCodeV2} from './scientific-launch-resources-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {scientificObserverWorkflowV2} from './scientific-observer-workflow-v2.js';
import {finalizerCompanionDefinitionV2} from './scientific-finalizer-companion-v2.js';
import {refreshLaunchControlV2} from './scientific-launch-refresh-v2.js';
import {assertScientificVersionStartPoliciesV2} from './scientific-start-policy-v2.js';
import {reviewScientificRegistrationWindowV2} from './scientific-registration-window-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import type {LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import type {DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const increment=(arn:string)=>{assert.match(arn,/:[1-9][0-9]*$/);return arn.replace(/:([1-9][0-9]*)$/,(_,n)=>':'+(BigInt(n)+1n));};
function replaceStrings(value:any,from:string,to:string):any {
 if(typeof value==='string')return value.split(from).join(to);
 if(Array.isArray(value))return value.map(v=>replaceStrings(v,from,to));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replaceStrings(v,from,to)]));
 return value;
}
export interface RenewalTemplateInputV2 {
 execution:any;executionHash:string;control:any;controlHash:string;oldPlan:LaunchPlanV2;plan:LaunchPlanV2;
 grant:LaunchAdmissionV2;scopeHash:string;validatorImageDigest:string;observerCode:LaunchCodeV2;dispatcherCode:LaunchCodeV2;now:number;
 /** Explicit local migration choice, not AWS authority. Legacy observer
  * definitions must never be silently republished or silently repaired. */
 repairObserverPayload?:boolean;
 /** Reviewed two-phase pilot migration. Task definitions must already contain
  * these exact image/command pins; observed revision ARNs enter the new plan. */
 pilotRuntimeMigration?:{pythonImageDigest:string;executionImageDigest:string};
}
export function renewScientificCampaignTemplatesV2(input:RenewalTemplateInputV2){
 const i=structuredClone(input);assert.equal(hash(i.execution),i.executionHash);assert.equal(hash(i.control),i.controlHash);
 const migration=i.pilotRuntimeMigration,runtimeMigration=Boolean(migration),pilot=i.plan.campaignId.startsWith('v2-pilot-');
 assertScientificVersionStartPoliciesV2(i.execution);reviewScientificRegistrationWindowV2(i.now,i.grant.deadline,7200);
 parseLaunchPlanV2(Buffer.from(JSON.stringify(i.plan)));parseLaunchPlanV2(Buffer.from(JSON.stringify(i.oldPlan)));
 const next=structuredClone(i.execution),r=next.Resources,b=i.execution.Resources;
 const readEnv=(id:string,key:string)=>JSON.parse(b[id].Properties.Environment.Variables[key]);
 const old:LaunchAdmissionV2=readEnv('ScientificV2ControllerFunction','SCIENTIFIC_CONTROLLER_PINS');
 const oldPins:DispatcherPinsV2=readEnv('ScientificV2DispatcherFunction','SCIENTIFIC_DISPATCHER_PINS');
 const oldCompletion=scientificCompletionPinsV2(i.plan.account,oldPins.observer.completion);
 assert.equal(old.campaignId,i.oldPlan.campaignId);assert.notEqual(i.plan.campaignId,old.campaignId);
 assert.match(i.plan.campaignId,pilot?/^v2-pilot-[A-Za-z0-9._-]+$/:/^v2-[a-f0-9]{32}$/);assert.equal(i.plan.account,i.oldPlan.account);
 if(pilot)assert.notEqual(i.plan.configurationHash,i.oldPlan.configurationHash);else assert.equal(i.plan.configurationHash,i.oldPlan.configurationHash);
 assert.deepEqual(i.plan.network,i.oldPlan.network);
 for(const stage of scientificStagesV2){
  if(!runtimeMigration)assert.deepEqual({...i.plan.stages[stage],settings:i.oldPlan.stages[stage].settings},i.oldPlan.stages[stage],'worker/science pin changed');
  else {
   assert(migration);const old=i.oldPlan.stages[stage],next=i.plan.stages[stage],expected=stage==='execution'?migration.executionImageDigest:migration.pythonImageDigest;
   assert.match(expected,/^sha256:[a-f0-9]{64}$/);assert.equal(next.imageDigest,expected);assert.equal(next.codeRevision,old.codeRevision);assert.equal(next.workerSeconds,pilot?120:old.workerSeconds);
   assert.match(next.taskDefinition,new RegExp(`^arn:aws:ecs:us-east-1:${i.plan.account}:task-definition/adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`));
   const task=r['ScientificV2'+stage[0].toUpperCase()+stage.slice(1)+'Task'],container=task?.Properties?.ContainerDefinitions?.[0];
   assert.equal(container?.Image,`${i.plan.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${expected}`);
   assert.deepEqual(container?.Command,[stage==='execution'?'--pilot-execution-v1':'--pilot-python-v1']);
  }
 }
 assert.deepEqual(readEnv('ScientificV2DispatcherFunction','SCIENTIFIC_LAUNCH_PINS'),old);
 assert.deepEqual(readEnv('ScientificV2ObserverFunction','SCIENTIFIC_OBSERVER_PINS'),oldPins.observer);
 for(const h of [i.scopeHash,i.validatorImageDigest])assert.match(h,/^sha256:[a-f0-9]{64}$/);
 assert.notEqual(i.scopeHash,oldPins.observer.scopeHash);assert.notEqual(i.validatorImageDigest,oldPins.observer.pin.codeHash);
 const completion={finalizerArn:increment(oldCompletion.finalizerArn),companionVersionArn:increment(oldCompletion.companionVersionArn)};
 const observerPlan={...old.observerPlan,functionArn:increment(old.observerPlan.functionArn),workflowVersionArn:increment(old.observerPlan.workflowVersionArn)};
 const pins:DispatcherPinsV2={dispatcherArn:increment(oldPins.dispatcherArn),observer:{...oldPins.observer,campaignId:i.plan.campaignId,configurationHash:i.plan.configurationHash,scopeHash:i.scopeHash,
  pin:{functionArn:increment(oldPins.observer.pin.functionArn),codeHash:i.validatorImageDigest},observerPlan,completion}};
 assert.deepEqual({...i.grant,campaignId:old.campaignId,configurationHash:old.configurationHash,controllerArn:old.controllerArn,workflowArn:old.workflowArn,plan:old.plan,deadline:old.deadline,observerPlan:old.observerPlan},old,'grant changed beyond renewal');
 assert.equal(i.grant.campaignId,i.plan.campaignId);assert.equal(i.grant.controllerArn,increment(old.controllerArn));assert.equal(i.grant.workflowArn,increment(old.workflowArn));assert.deepEqual(i.grant.observerPlan,observerPlan);
 assert(!['PENDING','UNPUBLISHED','null',old.plan.version].includes(i.grant.plan.version),'real new plan version required');
 const beforeLaunch=scientificLaunchPoliciesV2(old,i.oldPlan),afterLaunch=scientificLaunchPoliciesV2(i.grant,i.plan);
 const beforeObs=scientificObservationPoliciesV2(oldPins),afterObs=scientificObservationPoliciesV2(pins);
 const policy=(id:string,name:string,before:any,after:any)=>{
  const found=r[id].Properties.Policies.filter((x:any)=>x.PolicyName===name);assert.equal(found.length,1);
  assert.deepEqual(found[0].PolicyDocument,before,'policy baseline drift');found[0].PolicyDocument=after;
 };
 const rebindScope=(policies:any)=>replaceStrings(replaceStrings(replaceStrings(policies,old.campaignId,i.plan.campaignId),
  i.oldPlan.configurationHash,i.plan.configurationHash),i.oldPlan.configurationHash.slice(7),i.plan.configurationHash.slice(7));
 // Rebind exact campaign identifiers, never add broad v2-* or new API actions.
 for(const stage of scientificStagesV2){const id='ScientificV2'+stage[0].toUpperCase()+stage.slice(1)+'Role';
  assert.equal(r[id].Type,'AWS::IAM::Role');r[id].Properties.Policies=rebindScope(r[id].Properties.Policies);}
 for(const id of ['ScientificV2ValidatorRole','ScientificV2FinalizerRole','ScientificV2FinalizerCompanionRole']){
  let policies=rebindScope(r[id].Properties.Policies);
  policies=replaceStrings(policies,oldPins.observer.pin.functionArn,pins.observer.pin.functionArn);
  policies=replaceStrings(policies,oldCompletion.finalizerArn,completion.finalizerArn);r[id].Properties.Policies=policies;
 }
 policy('ScientificV2DispatcherRole','ScopedScientificObservation',beforeObs.dispatcher,afterObs.dispatcher);
 policy('ScientificV2DispatcherRole','StartBoundedScientificLaunch',beforeLaunch.dispatcherAddition,afterLaunch.dispatcherAddition);
 policy('ScientificV2ObserverRole','ScopedScientificObservation',beforeObs.observer,afterObs.observer);
 policy('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',beforeObs.observerWorkflow,afterObs.observerWorkflow);
 policy('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',beforeLaunch.launchWorkflow,afterLaunch.launchWorkflow);
 const seen=new Set<number>();
 for(const id of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB']){
  const document=r[id].Properties.PolicyDocument;assert.equal(document.Version,'2012-10-17');
  document.Statement=document.Statement.map((s:any)=>{const n=beforeLaunch.controller.Statement.findIndex(x=>hash(x)===hash(s));
   assert(n>=0&&!seen.has(n),'controller policy drift');seen.add(n);return afterLaunch.controller.Statement[n];});
  assert(JSON.stringify(document).length<=6144,'managed policy size');
 }
 assert.equal(seen.size,beforeLaunch.controller.Statement.length);
 const finalPins={campaignId:i.plan.campaignId,configurationHash:i.plan.configurationHash,pin:pins.observer.pin,scopeHash:i.scopeHash};
 assert.deepEqual(readEnv('ScientificV2FinalizerFunction','SCIENTIFIC_FINALIZER_PINS'),{campaignId:old.campaignId,configurationHash:old.configurationHash,pin:oldPins.observer.pin,scopeHash:oldPins.observer.scopeHash});
 r.ScientificV2FinalizerFunction.Properties.Environment={Variables:{SCIENTIFIC_FINALIZER_PINS:JSON.stringify(finalPins)}};
 r.ScientificV2ObserverFunction.Properties.Environment={Variables:{SCIENTIFIC_OBSERVER_PINS:JSON.stringify(pins.observer)}};
 // Same bounded ZIP validator as launch code, with observer namespace checked.
 assert(i.observerCode.key.startsWith('scientific-v2/observer/'));
 const observerCode=checkLaunchCodeV2({...i.observerCode,key:i.observerCode.key.replace('/observer/','/controller/')},i.plan.account,'controller');
 r.ScientificV2ObserverFunction.Properties.Code={...observerCode,S3Key:i.observerCode.key};
 const dispatcher=launchingDispatcherUpdateV2(pins,i.grant,i.plan,i.dispatcherCode);
 Object.assign(r.ScientificV2DispatcherFunction.Properties,{Code:dispatcher.Code,Environment:dispatcher.Environment});
 r.ScientificV2ControllerFunction.Properties.Environment={Variables:{SCIENTIFIC_CONTROLLER_PINS:JSON.stringify(i.grant)}};
 r.ScientificV2ValidatorFunction.Properties.Code={ImageUri:`${i.plan.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${i.validatorImageDigest}`};
 Object.assign(r.ScientificV2ValidatorFunction.Properties.Environment.Variables,{VALIDATOR_SCOPE_HASH:i.scopeHash,VALIDATOR_CODE_HASH:i.validatorImageDigest});
 for(const kind of ['Observer','Dispatcher','Controller','Finalizer','Validator']){
  const vars=r[`ScientificV2${kind}Function`].Properties.Environment.Variables;
  assert(Object.entries(vars).reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(String(v)),0)<=4096,'environment size');
 }
 const added:string[]=[],versionIds:Record<string,string>={};
 const addVersion=(kind:string,properties:any)=>{const legacy=`ScientificV2Renewal${kind}Version`;
  if(b[legacy]){assert.equal(b[legacy].Type,'AWS::Lambda::Version','invalid prior renewal version');assert.equal(b[legacy].DeletionPolicy,'Retain');assert.equal(b[legacy].UpdateReplacePolicy,'Retain');assert.deepEqual(b[legacy].Properties.FunctionName,{Ref:`ScientificV2${kind}Function`});}
  // A second renewal adds a unique resource; never repurpose a retained version.
  const id=b[legacy]?legacy+i.plan.campaignId.slice(3):legacy;assert(!r[id],'renewal already composed');
  r[id]={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{FunctionName:{Ref:`ScientificV2${kind}Function`},...properties}};added.push(id);versionIds[kind]=id;return id;};
 addVersion('Validator',{Description:`${i.validatorImageDigest};${i.scopeHash};campaign=${i.plan.campaignId}`});
 const finalizerVersion=addVersion('Finalizer',{CodeSha256:Buffer.from(r.ScientificV2FinalizerFunction.Properties.Code.S3Key.split('/').at(-1).replace('.zip',''),'hex').toString('base64')});
 const observerVersion=addVersion('Observer',{CodeSha256:i.observerCode.sha256Base64});
 addVersion('Dispatcher',{CodeSha256:i.dispatcherCode.sha256Base64});
 const controllerVersion=addVersion('Controller',{CodeSha256:Buffer.from(r.ScientificV2ControllerFunction.Properties.Code.S3Key.split('/').at(-1).replace('.zip',''),'hex').toString('base64')});
 const oldComp={campaignId:old.campaignId,configurationHash:old.configurationHash,functionArn:oldCompletion.finalizerArn};
 assert.deepEqual(b.ScientificV2FinalizerCompanion.Properties.Definition,finalizerCompanionDefinitionV2(oldComp));
 const expectedObserver=scientificObserverWorkflowV2(old.observerPlan.functionArn);
 assert(i.repairObserverPayload===undefined||typeof i.repairObserverPayload==='boolean');
 if(i.repairObserverPayload===true){
  const legacyObserver=structuredClone(expectedObserver);legacyObserver.States.Observe.Arguments.Payload='{% $states.input %}';
  assert.deepEqual(b.ScientificV2ObserverWorkflow.Properties.Definition,legacyObserver,'explicit repair supports only the recorded one-field legacy defect');
 }else assert.deepEqual(b.ScientificV2ObserverWorkflow.Properties.Definition,expectedObserver,'legacy observer requires an explicit payload-repair migration');
 assert.deepEqual(b.ScientificV2LaunchWorkflow.Properties.Definition,scientificLaunchWorkflowV2(old.controllerArn));
 r.ScientificV2FinalizerCompanion.Properties.Definition=finalizerCompanionDefinitionV2({...oldComp,campaignId:i.plan.campaignId,functionArn:completion.finalizerArn});
 r.ScientificV2ObserverWorkflow.Properties.Definition=scientificObserverWorkflowV2(observerPlan.functionArn);
 r.ScientificV2LaunchWorkflow.Properties.Definition=scientificLaunchWorkflowV2(i.grant.controllerArn);
 r.ScientificV2FinalizerCompanion.DependsOn=[finalizerVersion];r.ScientificV2ObserverWorkflow.DependsOn=[observerVersion];r.ScientificV2LaunchWorkflow.DependsOn=[controllerVersion];
 const retainedVersionReplacements=['ScientificV2FinalizerCompanionVersion','ScientificV2ObserverWorkflowVersion','ScientificV2LaunchWorkflowVersion'];
 for(const id of retainedVersionReplacements){assert.equal(r[id].Type,'AWS::StepFunctions::StateMachineVersion');r[id].DeletionPolicy='Retain';r[id].UpdateReplacePolicy='Retain';}
 assertScientificVersionStartPoliciesV2(next);
 const control=refreshLaunchControlV2(i.control,i.controlHash,oldPins.dispatcherArn,pins.dispatcherArn);
 const modified=Object.keys(b).filter(id=>hash(b[id])!==hash(r[id]));
 assert(Object.keys(next).every(k=>k==='Resources'||hash(next[k])===hash(i.execution[k])));
 return {execution:next,control:control.template,added,modified,versionIds,retainedVersionReplacements,controlModified:control.modified,pins,completion,grant:i.grant,
  plannedVersions:{validator:pins.observer.pin.functionArn,finalizer:completion.finalizerArn,observer:observerPlan.functionArn,dispatcher:pins.dispatcherArn,controller:i.grant.controllerArn,
   observerWorkflow:observerPlan.workflowVersionArn,companion:completion.companionVersionArn,launch:i.grant.workflowArn}};
}
