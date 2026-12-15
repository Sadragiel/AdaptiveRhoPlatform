/** Offline IAM cutover only. All five upstream functions stay disabled. The
 * original IAM/trust documents must still match a separately reviewed baseline.
 * Worker task references may cause retained revision replacements in CFN; both
 * change-set views and physical readback are mandatory before any activation. */
import assert from 'node:assert/strict';import {contentHash} from './cloud-worker-contract.js';
import {scientificUpstreamPoliciesV2} from './scientific-upstream-policies-v2.js';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2,scientificUpstreamStages,scientificUpstreamKinds,type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2} from './scientific-upstream-registry-v2.js';
import {inspectUpstreamFunctionV2} from './scientific-upstream-deployment-v2.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {scientificObserverWorkflowV2} from './scientific-observer-workflow-v2.js';
import {finalizerCompanionDefinitionV2} from './scientific-finalizer-companion-v2.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),title=(s:string)=>s[0].toUpperCase()+s.slice(1),
 replace=(v:any,from:string,to:string):any=>typeof v==='string'?v.split(from).join(to):Array.isArray(v)?v.map(x=>replace(x,from,to)):
  v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,replace(x,from,to)])):v;
export function patchScientificUpstreamPoliciesV2(b:any,pin:string,original:any,originalPin:string,p:ScientificUpstreamProfileV2,binding:ScientificUpstreamBindingV2,plan:LaunchPlanV2){
 assert.equal(hash(b),pin);assert.equal(hash(original),originalPin);const n=structuredClone(b),r=n.Resources,o=original.Resources,
  docs=scientificUpstreamPoliciesV2(p,binding,plan),old=JSON.parse(o.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS);
 assert.notEqual(old.observer.campaignId,p.campaignId);assert.equal(old.observer.configurationHash,p.configurationHash);assert.equal(old.observer.account,p.account);
 const ids=[...scientificUpstreamStages.map(s=>'ScientificV2'+title(s)+'Role'),'ScientificV2ValidatorRole','ScientificV2FinalizerRole','ScientificV2FinalizerCompanionRole',
  'ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB','ScientificV2DispatcherRole','ScientificV2ObserverRole','ScientificV2ObserverWorkflowRole','ScientificV2LaunchWorkflowRole'];
 for(const id of ids)assert.deepEqual(r[id],o[id],'unreviewed IAM drift: '+id);
 for(const kind of ['Validator','Finalizer',...scientificUpstreamKinds.map(title)])assert.equal(r['ScientificV2'+kind+'Function'].Properties.ReservedConcurrentExecutions,0);
 for(const k of scientificUpstreamKinds){const vars=r['ScientificV2'+title(k)+'Function'].Properties.Environment.Variables;
  assert.deepEqual(parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH),p);}
 assert.deepEqual(JSON.parse(r.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS),
  {campaignId:p.campaignId,configurationHash:p.configurationHash,pin:p.validator,scopeHash:p.scopeHash});
 assert.equal(r.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH,p.scopeHash);
 assert.equal(r.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_CODE_HASH,p.validator.codeHash);
 assert.deepEqual(r.ScientificV2FinalizerCompanion.Properties.Definition,finalizerCompanionDefinitionV2({campaignId:p.campaignId,configurationHash:p.configurationHash,functionArn:p.completion.finalizerArn}));
 assert.deepEqual(r.ScientificV2ObserverWorkflow.Properties.Definition,scientificObserverWorkflowV2(binding.dispatcher.observer.observerPlan.functionArn));
 assert.deepEqual(r.ScientificV2LaunchWorkflow.Properties.Definition,scientificLaunchWorkflowV2(binding.launch.controllerArn));
 const set=(id:string,name:string,document:any)=>{const candidates=r[id].Properties.Policies.filter((v:any)=>v.PolicyName===name);assert.equal(candidates.length,1);candidates[0].PolicyDocument=document;};
 set('ScientificV2DispatcherRole','ScopedScientificObservation',docs.dispatcher);
 // Dispatcher document above already contains the bounded launch statements.
 r.ScientificV2DispatcherRole.Properties.Policies=r.ScientificV2DispatcherRole.Properties.Policies.filter((v:any)=>v.PolicyName!=='StartBoundedScientificLaunch');
 assert.equal(r.ScientificV2DispatcherRole.Properties.Policies.length,1);
 set('ScientificV2ObserverRole','ScopedScientificObservation',docs.observer);
 set('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',docs.observerWorkflow);
 set('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',docs.launchWorkflow);
 for(const [index,id]of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'].entries())r[id].Properties.PolicyDocument=docs.controllerParts[index];
 for(const id of [...scientificUpstreamStages.map(s=>'ScientificV2'+title(s)+'Role'),'ScientificV2ValidatorRole','ScientificV2FinalizerRole','ScientificV2FinalizerCompanionRole']){
  let policies=replace(r[id].Properties.Policies,old.observer.campaignId,p.campaignId);
  policies=replace(policies,old.observer.pin.functionArn,p.validator.functionArn);policies=replace(policies,old.observer.completion.finalizerArn,p.completion.finalizerArn);
  r[id].Properties.Policies=policies;
 }
 for(const id of ids){const v=r[id];if(v.Type==='AWS::IAM::Role')assert(v.Properties.Policies.reduce((total:number,x:any)=>total+JSON.stringify(x.PolicyDocument).length,0)<=10240);}
 const modified=Object.keys(b.Resources).filter(id=>hash(b.Resources[id])!==hash(r[id]));assert.deepEqual(modified.slice().sort(),ids.slice().sort());
 return{template:n,added:[],removed:[],modified,allUpstreamFunctionsDisabled:true,registrationPolicyDraft:docs.registration,
  unchangedLegacyStages:['execution','reduction'],possibleRetainedTaskRevisions:scientificUpstreamStages.map(s=>'ScientificV2'+title(s)+'Task'),
  deployable:false,launchAuthorized:false,activationAuthorized:false};
}
/** Last pure projection after reviewed IAM and immutable registry readback.
 * It checks all qualified function configurations while still disabled. Never
 * call it with predicted GetFunction objects outside local tests. This does not
 * certify live rights, finance, user authority, or parent/adaptive readiness. */
export function activateScientificUpstreamProposalV2(b:any,pin:string,p:ScientificUpstreamProfileV2,row:unknown,
 observations:Record<'Validator'|'Finalizer'|'Controller'|'Observer'|'Dispatcher',{function:any;concurrency:any}>){
 assert.equal(hash(b),pin);const binding=readScientificUpstreamRegistryItemV2(p,row),expected={Validator:p.validator.functionArn,Finalizer:p.completion.finalizerArn,
  Controller:binding.launch.controllerArn,Observer:binding.dispatcher.observer.observerPlan.functionArn,Dispatcher:binding.dispatcher.dispatcherArn};
 assert.deepEqual(Object.keys(observations).sort(),Object.keys(expected).sort());const n=structuredClone(b),modified:string[]=[];
 for(const kind of Object.keys(expected) as (keyof typeof expected)[]){const o=observations[kind],read=inspectUpstreamFunctionV2(b,kind,o.function,o.concurrency),id='ScientificV2'+kind+'Function';
  assert.equal(read.functionArn,expected[kind]);n.Resources[id].Properties.ReservedConcurrentExecutions=1;modified.push(id);}
 return{template:n,added:[],removed:[],modified,deployable:false,launchAuthorized:false,
  requiredGates:['actual sealed registry readback','fresh actual IAM and idle inspection','full parent/adaptive readiness and finances','explicit activation approval']};
}
