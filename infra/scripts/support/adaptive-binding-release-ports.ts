/** Inert controller/launch binding adapters. No entry point, activation or run.
 * Launch binding reads the exact already-published capsule version, never HEAD
 * alone. Financial acceptance and operational rights remain separate gates. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveReleaseDependencies,releaseHash,type ReleaseCompletion,type ReleasePhase,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import type {HistoricalReleaseDependency} from '../../lib/adaptive-release-group.js';
import {patchAdaptiveControllerBinding,patchAdaptiveLaunchBinding,inspectAdaptiveControllerBinding,reviewAdaptiveBindingAddOnly,reviewAdaptiveLaunchBindingRenewal,type HostSnapshots} from '../../lib/adaptive-operational-binding.js';
import {adaptiveReleaseHosts} from '../../lib/adaptive-host-release-template.js';
import type {AdaptiveControllerDeployment} from '../../lib/adaptive-controller-deployment.js';
import type {AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import {parseAdaptiveLaunchReference} from '../../lib/adaptive-launch-host.js';
import {upstreamFunctionProof,upstreamWorkflowProof} from './scientific-upstream-release-ports.js';
import {createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseCfnDependencies,type ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

const activeChainPhases=['launch-binding','execution-cutover','parent-cutover','upstream-activation'] as const satisfies readonly ReleasePhase[];
export interface ActiveBindingBaselineProof {
  schemaVersion:'14B.active-binding-baseline.1';diagnosticEvidenceHash:string;launchRoleDriftEvidenceHash:string;
  expectedConcurrency:{controller:1;gateway:2;watchdog:1;completion:1;launch:1};
  expectedScientificConcurrency:{validator:1;finalizer:1;controller:1;observer:1;dispatcher:1};
  chain:Record<typeof activeChainPhases[number],HistoricalReleaseDependency>;
  postActivationOverlay?:{
    schemaVersion:'14B.watchdog-post-activation-overlay.1';diagnosticEvidenceHash:string;priorTemplateHash:string;
    currentTemplateHash:string;completionHash:string;completion:{
      schemaVersion:'14B.adaptive-watchdog-lambda-single-manifest-completion.1';approvalId:string;
      completedAt:number;stackStatus:'UPDATE_COMPLETE';templateHash:string;changeSetId:string;
      watchdogVersion:string;imageDigest:string;previousVersionPreserved:string;reservedConcurrency:1;
      eventInvokeConfig:{maximumRetryAttempts:0;maximumEventAgeInSeconds:60};scheduleTarget:string;
      scheduledInvocationVerified:true;logStream:string;registeredHostFailureAbsent:true;
      ecsIdle:true;workflowsIdle:true;awsWrites:{ecrPublications:0;cloudFormationPhaseWrites:3};
    };
  };
}
export type BindingReleaseRecipe={phase:'controller-binding'}|{phase:'launch-binding';workflow:any;reference:string;capsuleRaw:string;activeBaseline?:ActiveBindingBaselineProof};
export interface BindingReleaseInput {
  account:string;before:any;other:any;beforeInventory:ReleaseInventory;otherInventory:ReleaseInventory;
  plan:AdaptiveControllerDeployment;hostImage:string;snapshots:HostSnapshots;hostVersionIds:Record<string,string>;
  retained:Record<string,any>;recipe:BindingReleaseRecipe;timingDecision?:AdaptiveTimingDecisionInputs;controllerPlan?:AdaptiveControllerDeployment;
}
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>;
export function inspectActiveBindingBaseline(value:ActiveBindingBaselineProof|undefined){
 if(!value)return false;
 assert.equal(value.schemaVersion,'14B.active-binding-baseline.1');
 assert.equal(value.diagnosticEvidenceHash,'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12');
 assert.equal(value.launchRoleDriftEvidenceHash,'sha256:5d1d6ff72449cdac4a19a7b1aa323d5c96fe8c89af6e330fa8029d95b65f59d0');
 assert.deepEqual(value.expectedConcurrency,{controller:1,gateway:2,watchdog:1,completion:1,launch:1});
 assert.deepEqual(value.expectedScientificConcurrency,{validator:1,finalizer:1,controller:1,observer:1,dispatcher:1});
 assert.deepEqual(Object.keys(value.chain),[...activeChainPhases]);
 for(const phase of activeChainPhases){const pair:HistoricalReleaseDependency=value.chain[phase];assert.equal(pair.phase,phase);assert.equal(pair.plan.phase,phase);assert.equal(pair.completion.planHash,releaseHash(pair.plan));
  assert.equal(pair.completion.templateHash,pair.plan.templateHash);assert.equal(pair.completion.otherStackHash,pair.plan.otherStackHash);
  assert.deepEqual(Object.keys(pair.plan.dependencyReceipts).sort(),[...adaptiveReleaseDependencies[phase]].sort());}
 for(let i=1;i<activeChainPhases.length;i++){const prior=activeChainPhases[i-1],phase=activeChainPhases[i],predecessor:HistoricalReleaseDependency=value.chain[prior],current:HistoricalReleaseDependency=value.chain[phase],
   actual:string=current.plan.dependencyReceipts[prior],direct=releaseHash(predecessor.completion),receipt=current.adoptedDependencies?.[prior];
  if(actual===direct)assert(!receipt,'surplus active baseline adopted receipt');
  else {assert(receipt,'active baseline completion chain changed');assert.equal(actual,releaseHash(receipt),'active baseline adopted receipt changed');
   assert.equal(receipt.installedTemplateHash,predecessor.completion.templateHash);assert.equal(receipt.approvalEvidenceHash,predecessor.completion.planHash);
   assert.equal(receipt.readbackHash,releaseHash({qualifiedReadbackHash:predecessor.completion.qualifiedReadbackHash,
    retainedResourceReadbackHash:predecessor.completion.retainedResourceReadbackHash}));}}
 const overlay=value.postActivationOverlay;
  if(overlay){
  assert.equal(overlay.schemaVersion,'14B.watchdog-post-activation-overlay.1');
  assert.equal(overlay.diagnosticEvidenceHash,'sha256:92607b4d3f946a549c2caf3adc98387a2ecfa4faf3a504ae087a78beb693d0ff');
  assert.equal(overlay.priorTemplateHash,value.chain['upstream-activation'].completion.templateHash);
  assert.equal(overlay.currentTemplateHash,overlay.completion.templateHash);
  assert.equal(overlay.completionHash,releaseHash(overlay.completion),'post-activation completionHash changed');
  const c=overlay.completion;
  assert.equal(c.schemaVersion,'14B.adaptive-watchdog-lambda-single-manifest-completion.1');
  assert.match(c.approvalId,/^ADAPTIVE-WATCHDOG-LAMBDA-SINGLE-MANIFEST-RECOVERY-[0-9]{14}$/);
  assert(Number.isSafeInteger(c.completedAt)&&c.completedAt>0);assert.equal(c.stackStatus,'UPDATE_COMPLETE');
  assert.match(c.templateHash,/^sha256:[a-f0-9]{64}$/);assert.match(c.changeSetId,/^arn:aws:cloudformation:us-east-1:[0-9]{12}:changeSet\//);
  assert.match(c.watchdogVersion,/^[1-9][0-9]{0,8}$/);assert.match(c.previousVersionPreserved,/^[1-9][0-9]{0,8}$/);
  assert.equal(c.watchdogVersion,'6');assert.equal(c.imageDigest,'sha256:0787a6eb9034dc9e34d3a968c90090185d166c1e18854e69dec2be9a345aa5f2');
  assert.notEqual(c.watchdogVersion,c.previousVersionPreserved);assert.match(c.imageDigest,/^sha256:[a-f0-9]{64}$/);
  assert.equal(c.reservedConcurrency,1);assert.deepEqual(c.eventInvokeConfig,{maximumRetryAttempts:0,maximumEventAgeInSeconds:60});
  assert.match(c.scheduleTarget,new RegExp(`:function:adaptive-rho-dev-adaptive-watchdog:${c.watchdogVersion}$`));
  assert.equal(c.scheduledInvocationVerified,true);assert.equal(c.registeredHostFailureAbsent,true);
  assert.equal(c.ecsIdle,true);assert.equal(c.workflowsIdle,true);
  assert.deepEqual(c.awsWrites,{ecrPublications:0,cloudFormationPhaseWrites:3});
 }
 return true;
}
function retainedLambdaVersionProof(value:any){
  const state=value?.Configuration?.State;
  assert(state==='Active'||state==='Inactive','retained Lambda version is neither active nor idle');
  if(state==='Inactive'){
    assert.equal(value.Configuration.StateReasonCode,'Idle','inactive retained Lambda version is not idle');
    assert.equal(value.Configuration.StateReason,'The function is currently idle.','unexpected inactive retained Lambda reason');
  }
  return upstreamFunctionProof(value);
}
export function composeAdaptiveBindingRelease(raw:BindingReleaseInput){
  const input=structuredClone(raw),r=input.recipe;assert.match(input.account,/^\d{12}$/);assert.equal(input.account.length,12);
  assert.equal(input.plan.profile.runtime.cluster.split(':')[4],input.account);
  assert.deepEqual(Object.keys(input.hostVersionIds).sort(),[...adaptiveReleaseHosts].sort());
  for(const role of adaptiveReleaseHosts){const id=input.hostVersionIds[role],v=input.before.Resources[id],s=input.snapshots[role];
    assert.equal(v?.Type,'AWS::Lambda::Version');assert.deepEqual(v.Properties.FunctionName,{Ref:'Adaptive'+title(role)+'Function'});
    assert.equal(input.beforeInventory[id]?.physicalId,s.function.Configuration.FunctionArn);
    s.function=upstreamFunctionProof(s.function);}
  const retainedIds=Object.entries<any>(input.before.Resources).filter(([id,v])=>id.startsWith('Adaptive')&&v.Type==='AWS::Lambda::Version').map(([id])=>id).sort();
  assert.deepEqual(Object.keys(input.retained).sort(),retainedIds,'incomplete retained adaptive versions');
  for(const id of retainedIds){const value=input.retained[id];assert.equal(value.Configuration?.FunctionArn,input.beforeInventory[id]?.physicalId);
    input.retained[id]=retainedLambdaVersionProof(value);}
  const active=r.phase==='launch-binding'&&inspectActiveBindingBaseline(r.activeBaseline),overlay=active?r.activeBaseline!.postActivationOverlay:undefined,
   activeBaselineTemplateHash=active?(overlay?.currentTemplateHash??r.activeBaseline!.chain['upstream-activation'].completion.templateHash):undefined;
  if(r.phase==='launch-binding'){
    assert.equal(input.beforeInventory.AdaptiveControllerWorkflowVersion?.physicalId,r.workflow.stateMachineArn);
    assert.equal(input.before.Resources.AdaptiveControllerWorkflowVersion?.Type,'AWS::StepFunctions::StateMachineVersion');
    assert.deepEqual(input.before.Resources.AdaptiveControllerWorkflowVersion.Properties.StateMachineArn,{Ref:'AdaptiveControllerWorkflow'});
    for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher'] as const){
      const key=kind.toLowerCase() as keyof ActiveBindingBaselineProof['expectedScientificConcurrency'];
      assert.equal(input.before.Resources['ScientificV2'+kind+'Function'].Properties.ReservedConcurrentExecutions,
        active?r.activeBaseline!.expectedScientificConcurrency[key]:0);
    }
  }
  const projection=r.phase==='controller-binding'?
    patchAdaptiveControllerBinding(input.before,releaseHash(input.before),input.plan,input.snapshots,input.hostImage):
    patchAdaptiveLaunchBinding(input.before,releaseHash(input.before),input.plan,input.snapshots,r.workflow.stateMachineArn,r.workflow,r.reference,r.capsuleRaw,input.hostImage,input.timingDecision,input.controllerPlan,activeBaselineTemplateHash,
      overlay?{version:overlay.completion.watchdogVersion,imageDigest:overlay.completion.imageDigest,historicalVersion:input.plan.profile.watchdog.functionVersion}:undefined);
  // Preserve the already-reviewed effects bytes. The CFN transport derives
  // the one permitted retained Lambda-version replacement from the exact
  // launch phase, effect set and old/new template semantics instead of adding
  // a marker that would retroactively change reviewedEffectsHash.
  const effects={added:projection.added,modified:projection.modified,removed:projection.removed};
  return {input,projection,effects,retainedIds,inputHash:releaseHash(input),templateHash:releaseHash(projection.template),
    baselineHash:releaseHash(input.before),reviewedEffectsHash:releaseHash(effects)};
}
export function createAdaptiveBindingReleasePorts(plan:ReleaseTransactionPlan,raw:BindingReleaseInput,d:Dependencies){
  const c=composeAdaptiveBindingRelease(raw),{input,projection}=c,r=input.recipe;
  assert.equal(plan.phase,r.phase);assert.equal(plan.inputHash,c.inputHash);
  async function snapshots(call:ReleaseAwsCall){
    const active=r.phase==='launch-binding'&&inspectActiveBindingBaseline(r.activeBaseline);
    const retained:Record<string,any>={};
    for(const id of c.retainedIds){const actual=retainedLambdaVersionProof(await call('lambda:get-function',{FunctionName:input.beforeInventory[id].physicalId}));
      assert.deepEqual(actual,input.retained[id],'retained version drift: '+id);retained[id]=actual;}
    for(const role of adaptiveReleaseHosts){const s=input.snapshots[role],p=input.before.Resources['Adaptive'+title(role)+'Function'].Properties;
      assert.deepEqual(retained[input.hostVersionIds[role]],s.function);
      const expected=active?r.activeBaseline!.expectedConcurrency[role]:0;
      assert.equal((await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName})).ReservedConcurrentExecutions,expected);
      const latest=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:p.FunctionName}));
      const norm=(x:any)=>{const n=structuredClone(x);for(const k of ['FunctionArn','Version','RevisionId','LastModified','Description'])delete n.Configuration[k];return n;};
      assert.equal(latest.Configuration.Version,'$LATEST');assert.equal(latest.Configuration.Description,p.Description??'');
      assert.equal(latest.Configuration.FunctionArn,s.function.Configuration.FunctionArn.replace(/:\d+$/,''));
      assert.deepEqual(norm(latest),norm(s.function),'latest adaptive host drift');}
    for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher']){const p=input.before.Resources['ScientificV2'+kind+'Function'].Properties;
      assert.equal((await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName})).ReservedConcurrentExecutions,p.ReservedConcurrentExecutions);}
    const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
    assert.equal(alias.FunctionVersion,active?input.plan.profile.gateway.functionVersion:input.beforeInventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1));
    assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
    return retained;
  }
  async function capsule(call:ReleaseAwsCall){if(r.phase!=='launch-binding')return;
    const ref=parseAdaptiveLaunchReference(r.reference),bucket=`adaptive-rho-dev-artifacts-${input.account}-us-east-1`;
    const actual=await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:ref.key,VersionId:ref.version,ChecksumMode:'ENABLED'});
    assert.equal(actual.VersionId,ref.version);assert.equal(actual.ContentLength,ref.bytes);assert.equal(actual.ServerSideEncryption,'AES256');
    assert.equal(contentHash(Buffer.from(actual.Body)),ref.sha256);assert.equal(Buffer.from(actual.Body).toString('utf8'),r.capsuleRaw);
    const observed=await call('stepfunctions:describe-state-machine',{stateMachineArn:r.workflow.stateMachineArn});
    assert.deepEqual(upstreamWorkflowProof(observed),upstreamWorkflowProof(r.workflow),'controller predecessor drift');
    inspectAdaptiveControllerBinding(input.controllerPlan??input.plan,r.workflow.stateMachineArn,observed);
  }
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:projection.template,
    beforeInventory:input.beforeInventory,otherInventory:input.otherInventory,input,effects:c.effects},{...d,
    review:(s,x,t)=>{if(projection.added.length)reviewAdaptiveBindingAddOnly(s,x,t,projection.template,input.before,projection.added);
      else reviewAdaptiveLaunchBindingRenewal(s,x,t,projection.template,input.before,projection.modified);},
    async inspectResources(_,call){await snapshots(call);await capsule(call);},
    async readback(inventory,call){const retained=await snapshots(call);await capsule(call);
      if(r.phase==='controller-binding'){
        const arn=inventory.AdaptiveControllerWorkflowVersion.physicalId,workflow=await call('stepfunctions:describe-state-machine',{stateMachineArn:arn});
        const checked=inspectAdaptiveControllerBinding(input.plan,arn,workflow),base=inventory.AdaptiveControllerWorkflow.physicalId;
        assert.equal(arn.replace(/:\d+$/,''),base);
        const latest=await call('stepfunctions:describe-state-machine',{stateMachineArn:base});
        assert.equal(latest.stateMachineArn,base);assert.deepEqual({...upstreamWorkflowProof(latest),stateMachineArn:arn},upstreamWorkflowProof(workflow));
        return {qualified:{workflow,checked},retained};
      }
      const p=projection.template.Resources.AdaptiveLaunchFunction.Properties,arn=inventory.AdaptiveLaunchOperationalVersion.physicalId,
        fn=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:arn})),latest=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:p.FunctionName})),
        concurrency=await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName}),active=r.activeBaseline!==undefined;
      assert.equal(concurrency.ReservedConcurrentExecutions,active?r.activeBaseline!.expectedConcurrency.launch:0);assert.match(arn,new RegExp(`^arn:aws:lambda:us-east-1:${input.account}:function:${p.FunctionName}:[1-9][0-9]{0,8}$`));
      const base=arn.replace(/:\d+$/,'');assert.equal(inventory.AdaptiveLaunchFunction.physicalId,p.FunctionName);
      for(const [value,version,description] of [[fn,arn.split(':').at(-1),projection.template.Resources.AdaptiveLaunchOperationalVersion.Properties.Description],[latest,'$LATEST',p.Description??'']] as const){
        const cfg=value.Configuration;assert.equal(cfg.FunctionArn,version==='$LATEST'?base:arn);assert.equal(cfg.Version,version);assert.equal(cfg.Description,description);
        assert.equal(cfg.FunctionName,p.FunctionName);assert.equal(cfg.State,'Active');assert.equal(cfg.LastUpdateStatus,'Successful');assert.equal(cfg.PackageType,'Image');
        assert.equal(cfg.Role,`arn:aws:iam::${input.account}:role/${p.FunctionName}`);assert.equal(cfg.MemorySize,p.MemorySize);assert.equal(cfg.Timeout,p.Timeout);
        assert.deepEqual(cfg.Architectures,p.Architectures);assert.deepEqual(cfg.Environment,p.Environment);assert(!cfg.Environment?.Error);
        assert.deepEqual(cfg.EphemeralStorage,p.EphemeralStorage);assert.deepEqual(cfg.ImageConfigResponse?.ImageConfig,p.ImageConfig);assert(!cfg.ImageConfigResponse?.Error);
        assert.equal(cfg.LoggingConfig?.LogGroup,projection.template.Resources.AdaptiveLaunchLog.Properties.LogGroupName);assert.equal(value.Code.ResolvedImageUri,p.Code.ImageUri);
      }
      return {qualified:{function:fn,concurrency,capsuleReference:parseAdaptiveLaunchReference(r.reference),financialEvidenceVerified:false},retained};
    },
  });
}
