import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {planResearchFastPathRuntimeIamRenewal,researchFastPathRuntimeIamLogicalIds}
 from '../lib/research-fast-path-runtime-iam-renewal.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {upstreamFixture,hash} from './fixtures/scientific-upstream.js';

function fixture(){
 const f=upstreamFixture(),account=f.profile.account,campaign='v2-adaptive-e2e-20261011185603',
  plan=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/publication/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account).replaceAll(f.profile.campaignId,campaign));
 plan.campaignId=campaign;const planHash=contentHash(Buffer.from(JSON.stringify(plan)));
 const profile={...f.profile,campaignId:campaign,plan:{key:`scientific-v2/launch-plans/${campaign}/${planHash.slice(7)}.json`,version:'EXACT_VERSION',sha256:planHash,bytes:Buffer.byteLength(JSON.stringify(plan))}};
 const versions={controller:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:7`,observer:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:6`,dispatcher:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:8`,observerWorkflow:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:6`,launchWorkflow:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:7`};
 const routing=planResearchFastPathRouting(f.profile,f.binding,profile,versions,{now:2_000_000_000,deadline:2_000_050_000,rateExpiry:2_000_053_000,rateId:'step5-test'}),
  expected=scientificUpstreamPoliciesV2(profile,routing.binding,plan),template=structuredClone(f.b);
 for(const kind of ['Controller','Observer','Dispatcher'])template.Resources[`ScientificV2${kind}Function`].Properties.Environment={Variables:{SCIENTIFIC_UPSTREAM_PROFILE:JSON.stringify(profile),SCIENTIFIC_UPSTREAM_PROFILE_HASH:hash(profile)}};
 for(const id of researchFastPathRuntimeIamLogicalIds)template.Resources[id]??=id.includes('Role')?{Type:'AWS::IAM::Role',Properties:{Policies:[]}}:{Type:'AWS::IAM::ManagedPolicy',Properties:{PolicyDocument:{Version:'2012-10-17',Statement:[]}}};
 const set=(id:string,name:string,doc:any)=>{const p=template.Resources[id].Properties.Policies??=[];const found=p.find((x:any)=>x.PolicyName===name);if(found)found.PolicyDocument={Version:'2012-10-17',Statement:[]};else p.push({PolicyName:name,PolicyDocument:{Version:'2012-10-17',Statement:[]}});};
 set('ScientificV2DispatcherRole','ScopedScientificObservation',expected.dispatcher);set('ScientificV2ObserverRole','ScopedScientificObservation',expected.observer);
 set('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',expected.observerWorkflow);set('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',expected.launchWorkflow);
 template.Resources.ScientificV2ControllerPolicyA.Properties.PolicyDocument={Version:'2012-10-17',Statement:[]};template.Resources.ScientificV2ControllerPolicyB.Properties.PolicyDocument={Version:'2012-10-17',Statement:[]};
 return{template,profile,routing,plan};
}

test('runtime IAM renewal changes exactly six complete documents and preserves active hosts',()=>{
 const f=fixture(),r=planResearchFastPathRuntimeIamRenewal({template:f.template,expectedTemplateHash:hash(f.template),profile:f.profile,binding:f.routing.binding,launchPlan:f.plan});
 assert.deepEqual(r.modified,[...researchFastPathRuntimeIamLogicalIds]);assert.deepEqual(r.added,[]);assert.deepEqual(r.removed,[]);
 for(const [id,value] of Object.entries(f.template.Resources))if(!r.modified.includes(id as any))assert.deepEqual(r.template.Resources[id],value,id);
 for(const kind of ['Controller','Observer','Dispatcher'])assert.equal(r.template.Resources[`ScientificV2${kind}Function`].Properties.ReservedConcurrentExecutions,1);
});

test('runtime IAM renewal rejects replay, baseline drift, profile drift and unrelated mutation',()=>{
 const f=fixture(),input={template:f.template,expectedTemplateHash:hash(f.template),profile:f.profile,binding:f.routing.binding,launchPlan:f.plan},r=planResearchFastPathRuntimeIamRenewal(input);
 assert.throws(()=>planResearchFastPathRuntimeIamRenewal({...input,template:r.template,expectedTemplateHash:hash(r.template)}));
 assert.throws(()=>planResearchFastPathRuntimeIamRenewal({...input,expectedTemplateHash:hash('wrong')}));
 const drift=structuredClone(f.template);drift.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH=hash('wrong');
 assert.throws(()=>planResearchFastPathRuntimeIamRenewal({...input,template:drift,expectedTemplateHash:hash(drift)}));
});
