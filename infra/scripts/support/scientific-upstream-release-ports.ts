/** Concrete inert upstream adapters. No entry point, IAM edits, activation or
 * invocation. Qualified observations are tied to actual CFN physical IDs and
 * re-read before writes; they are never derived by incrementing a version. */
import assert from 'node:assert/strict';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {patchUpstreamValidatorV2,patchUpstreamFinalizerV2,patchUpstreamCompanionV2,patchRegisteredUpstreamHostsV2,
  patchRegisteredUpstreamWorkflowsV2,inspectUpstreamFunctionV2,inspectUpstreamWorkflowV2,type UpstreamScopeTargetV2,type UpstreamZipReceiptV2} from '../../lib/scientific-upstream-deployment-v2.js';
import {scientificUpstreamKinds,type ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import {reviewScientificUpstreamRelease,upstreamReleaseEffects} from '../../lib/scientific-upstream-release-review.js';
import {createAdaptiveCfnReleasePorts,type ReleaseCfnDependencies,type ReleaseInventory,type ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

export type UpstreamReleasePhase='validator'|'finalizer'|'companion'|'registered-upstream-hosts'|'upstream-workflows';
export type FunctionObservation={function:any;concurrency:any};
export type UpstreamReleaseRecipe=
  |{phase:'validator';target:UpstreamScopeTargetV2}
  |{phase:'finalizer';target:UpstreamScopeTargetV2;validator:FunctionObservation;validatorVersionId:string}
  |{phase:'companion';target:UpstreamScopeTargetV2;finalizer:FunctionObservation;finalizerVersionId:string}
  |{phase:'registered-upstream-hosts';profile:ScientificUpstreamProfileV2;codes:Record<'controller'|'observer'|'dispatcher',UpstreamZipReceiptV2>;
      validator:FunctionObservation;validatorVersionId:string;finalizer:FunctionObservation;finalizerVersionId:string;companion:any}
  |{phase:'upstream-workflows';observations:Record<'controller'|'observer'|'dispatcher',FunctionObservation>;versionIds:Record<string,string>};
export interface UpstreamReleaseInput {
  account:string;before:any;other:any;beforeInventory:ReleaseInventory;otherInventory:ReleaseInventory;
  recipe:UpstreamReleaseRecipe;
  /** Snapshot every affected retained immutable version before approval. */
  retained:Record<string,any>;
}
type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>;
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export function upstreamFunctionProof(v:any){assert(v?.Configuration);return {Configuration:v.Configuration,
  Code:v.Code?.ResolvedImageUri?{ResolvedImageUri:v.Code.ResolvedImageUri}:{}};}
export function upstreamWorkflowProof(v:any){
  const definition=typeof v?.definition==='string'?JSON.parse(v.definition):structuredClone(v?.definition);
  assert(definition&&typeof definition==='object'&&!Array.isArray(definition),'invalid workflow definition proof');
  return {stateMachineArn:v.stateMachineArn,definition,roleArn:v.roleArn,
    type:v.type,status:v.status,loggingConfiguration:v.loggingConfiguration,tracingConfiguration:v.tracingConfiguration,
    revisionId:v.revisionId,encryptionConfiguration:v.encryptionConfiguration};
}
function functionRef(input:UpstreamReleaseInput,id:string,kind:string,observation:FunctionObservation){
  assert.equal(input.before.Resources[id]?.Type,'AWS::Lambda::Version');assert.deepEqual(input.before.Resources[id].Properties.FunctionName,{Ref:'ScientificV2'+kind+'Function'});
  assert.equal(input.beforeInventory[id]?.physicalId,observation.function?.Configuration?.FunctionArn);
  return inspectUpstreamFunctionV2(input.before,kind,observation.function,observation.concurrency);
}
function bindings(input:UpstreamReleaseInput){const r=input.recipe;
  if(r.phase==='finalizer')return [{kind:'Validator',id:r.validatorVersionId,value:r.validator}];
  if(r.phase==='companion')return [{kind:'Finalizer',id:r.finalizerVersionId,value:r.finalizer}];
  if(r.phase==='registered-upstream-hosts')return [{kind:'Validator',id:r.validatorVersionId,value:r.validator},{kind:'Finalizer',id:r.finalizerVersionId,value:r.finalizer}];
  if(r.phase==='upstream-workflows')return scientificUpstreamKinds.map(k=>({kind:title(k),id:r.versionIds[k],value:r.observations[k]}));
  return [];
}
export function composeScientificUpstreamRelease(raw:UpstreamReleaseInput){
  const input=structuredClone(raw),r=input.recipe,b=input.before,pin=releaseHash(b);assert.match(input.account,/^\d{12}$/);assert.equal(input.account.length,12);
  if('target' in r)assert.equal(r.target.account,input.account);if('profile' in r)assert.equal(r.profile.account,input.account);
  for(const dep of bindings(input)){dep.value.function=upstreamFunctionProof(dep.value.function);functionRef(input,dep.id,dep.kind,dep.value);}
  if(r.phase==='registered-upstream-hosts'){
    assert.equal(r.profile.validator.functionArn,r.validator.function.Configuration.FunctionArn);
    assert.equal(r.profile.completion.finalizerArn,r.finalizer.function.Configuration.FunctionArn);
    assert.equal(r.profile.validator.codeHash,b.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_CODE_HASH);
    assert.equal(r.profile.scopeHash,b.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH);
    const pins=JSON.parse(b.Resources.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS);
    assert.deepEqual(pins,{campaignId:r.profile.campaignId,configurationHash:r.profile.configurationHash,pin:r.profile.validator,scopeHash:r.profile.scopeHash});
    assert.equal(r.profile.completion.companionVersionArn,input.beforeInventory.ScientificV2FinalizerCompanionVersion.physicalId);
    inspectUpstreamWorkflowV2(b,'ScientificV2FinalizerCompanion',r.profile.completion.companionVersionArn,r.companion,input.account);
  }
  const projection=r.phase==='validator'?patchUpstreamValidatorV2(b,pin,r.target):
    r.phase==='finalizer'?patchUpstreamFinalizerV2(b,pin,r.target,r.validator.function,r.validator.concurrency):
    r.phase==='companion'?patchUpstreamCompanionV2(b,pin,r.target,r.finalizer.function,r.finalizer.concurrency,r.finalizerVersionId):
    r.phase==='registered-upstream-hosts'?patchRegisteredUpstreamHostsV2(b,pin,r.profile,r.codes):
    patchRegisteredUpstreamWorkflowsV2(b,pin,r.observations,r.versionIds);
  const versionIds:Record<string,string>={};
  for(const id of projection.added){const fn=projection.template.Resources[id].Properties.FunctionName.Ref;
    versionIds[fn.slice('ScientificV2'.length,-'Function'.length)]=id;}
  const workflowIds=projection.modified.filter(id=>b.Resources[id].Type==='AWS::StepFunctions::StateMachine');
  const affected=new Set([...projection.modified,...workflowIds]);
  const retainedIds=Object.entries<any>(b.Resources).filter(([,v])=>
    v.Type==='AWS::Lambda::Version'?affected.has(v.Properties.FunctionName?.Ref):
      v.Type==='AWS::StepFunctions::StateMachineVersion'&&affected.has(v.Properties.StateMachineArn?.Ref)).map(([id])=>id).sort();
  assert.deepEqual(Object.keys(input.retained).sort(),retainedIds,'incomplete retained immutable-version snapshots');
  for(const id of retainedIds){const type=b.Resources[id].Type,arn=input.beforeInventory[id]?.physicalId,v=input.retained[id];assert(arn);
    if(type==='AWS::Lambda::Version'){assert.equal(v.Configuration?.FunctionArn,arn);assert.equal(v.Configuration.State,'Active');input.retained[id]=upstreamFunctionProof(v);}
    else {assert.equal(v.stateMachineArn,arn);assert.equal(v.status,'ACTIVE');upstreamWorkflowProof(v);}}
  const effects=upstreamReleaseEffects(projection);
  return {input,projection,effects,versionIds,workflowIds,retainedIds,inputHash:releaseHash(input),baselineHash:pin,
    templateHash:releaseHash(projection.template),reviewedEffectsHash:releaseHash(effects)};
}
export function createScientificUpstreamReleasePorts(plan:ReleaseTransactionPlan,raw:UpstreamReleaseInput,d:Dependencies){
  const c=composeScientificUpstreamRelease(raw),{input,projection,versionIds,workflowIds,retainedIds}=c;
  assert.equal(plan.phase,input.recipe.phase);assert.equal(plan.inputHash,c.inputHash);
  async function retained(call:ReleaseAwsCall){const out:Record<string,unknown>={};
    for(const id of retainedIds){const v=input.retained[id],arn=input.beforeInventory[id].physicalId;
      if(input.before.Resources[id].Type==='AWS::Lambda::Version'){
        const actual=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:arn}));assert.deepEqual(actual,upstreamFunctionProof(v),'old Lambda version drift: '+id);out[id]=actual;
      }else {const actual=upstreamWorkflowProof(await call('stepfunctions:describe-state-machine',{stateMachineArn:arn}));
        assert.deepEqual(actual,upstreamWorkflowProof(v),'old workflow version drift: '+id);out[id]=actual;}}
    return out;
  }
  async function dependencies(call:ReleaseAwsCall){
    for(const dep of bindings(input)){const fn=await call('lambda:get-function',{FunctionName:input.beforeInventory[dep.id].physicalId}),
      concurrency=await call('lambda:get-function-concurrency',{FunctionName:fn.Configuration.FunctionName});
      functionRef(input,dep.id,dep.kind,{function:fn,concurrency});assert.deepEqual(upstreamFunctionProof(fn),upstreamFunctionProof(dep.value.function));}
    if(input.recipe.phase==='registered-upstream-hosts'){
      const actual=await call('stepfunctions:describe-state-machine',{stateMachineArn:input.recipe.profile.completion.companionVersionArn});
      assert.deepEqual(upstreamWorkflowProof(actual),upstreamWorkflowProof(input.recipe.companion));}
  }
  async function guards(template:any,call:ReleaseAwsCall){
    for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher']){
      const p=template.Resources['ScientificV2'+kind+'Function'].Properties,
        actual=await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName});
      assert.equal(actual.ReservedConcurrentExecutions,p.ReservedConcurrentExecutions,'upstream concurrency drift: '+kind);}
    // These phases may disable old upstream hosts, but cannot activate adaptive
    // hosts or move their gateway alias while the rest of the system is unbound.
    for(const role of ['controller','gateway','watchdog','completion'])assert.equal((await call('lambda:get-function-concurrency',{
      FunctionName:'adaptive-rho-dev-adaptive-'+role})).ReservedConcurrentExecutions,0);
    const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
    assert.equal(alias.FunctionVersion,input.beforeInventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1));
    assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
  }
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:projection.template,
    beforeInventory:input.beforeInventory,otherInventory:input.otherInventory,input,effects:c.effects},{...d,
    review:(s,x,t)=>{reviewScientificUpstreamRelease(input.before,projection,s,x,t);},
    async inspectResources(_inventory,call){await guards(input.before,call);await retained(call);await dependencies(call);},
    async readback(inventory,call){
      await guards(projection.template,call);await dependencies(call);const old=await retained(call),functions:Record<string,FunctionObservation>={},workflows:Record<string,any>={};
      for(const [kind,id] of Object.entries(versionIds)){
        const arn=inventory[id].physicalId,fn=await call('lambda:get-function',{FunctionName:arn}),p=projection.template.Resources['ScientificV2'+kind+'Function'].Properties,
          concurrency=await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName});
        assert.equal(fn.Configuration.FunctionArn,arn);inspectUpstreamFunctionV2(projection.template,kind,fn,concurrency);
        assert.equal(fn.Configuration.Description,projection.template.Resources[id].Properties.Description);
        const latest=await call('lambda:get-function',{FunctionName:p.FunctionName});assert.equal(latest.Configuration.Description,p.Description??'');
        assert.equal(latest.Configuration.Version,'$LATEST');assert.equal(latest.Configuration.FunctionArn,arn.replace(/:\d+$/,''));
        const normalize=(o:any)=>{const v=structuredClone(upstreamFunctionProof(o));for(const k of ['FunctionArn','Version','RevisionId','LastModified','Description'])delete v.Configuration[k];return v;};
        assert.deepEqual(normalize(latest),normalize(fn),'latest/qualified function drift');functions[kind]={function:upstreamFunctionProof(fn),concurrency};
      }
      for(const id of workflowIds){const arn=inventory[id+'Version'].physicalId,actual=await call('stepfunctions:describe-state-machine',{stateMachineArn:arn});
        inspectUpstreamWorkflowV2(projection.template,id,arn,actual,input.account);
        const latest=await call('stepfunctions:describe-state-machine',{stateMachineArn:inventory[id].physicalId});
        assert.equal(latest.stateMachineArn,inventory[id].physicalId);assert.equal(arn.replace(/:\d+$/,''),latest.stateMachineArn);
        const normalize=(o:any)=>{const v=upstreamWorkflowProof(o);return {...v,stateMachineArn:'SAME_BASE'};};
        assert.deepEqual(normalize(latest),normalize(actual),'latest/qualified workflow drift');workflows[id]=actual;
      }
      return {qualified:{functions,workflows,versionIds,workflowIds},retained:old};
    },
  });
}
