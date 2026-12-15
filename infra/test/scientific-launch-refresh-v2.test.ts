import test from 'node:test';import assert from 'node:assert/strict';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
import {scientificLaunchResourcesV2,launchingDispatcherUpdateV2} from '../lib/scientific-launch-resources-v2.js';
import {refreshLaunchExecutionV2,refreshLaunchParentTransportV2,refreshLaunchControlV2} from '../lib/scientific-launch-refresh-v2.js';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {reviewScientificRegistrationWindowV2,proposeScientificRegistrationWindowV2} from '../lib/scientific-registration-window-v2.js';
import {priceLaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {makeScientificControllerHostV2} from '../lib/scientific-controller-host-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function fixture(){
 const f=launchFixtureV2(),a=f.plan.account;
 f.grant.rateExpiry=20000;f.grant.observerPlan.rateValidUntil=20000;
 const pins={dispatcherArn:f.grant.controllerArn.replace('controller:1','dispatcher:2'),observer:{account:a,campaignId:f.plan.campaignId,configurationHash:f.plan.configurationHash,scopeHash:f.plan.configurationHash,pin:{functionArn:f.grant.controllerArn.replace('controller','validator'),codeHash:f.plan.configurationHash},observerPlan:f.grant.observerPlan,availableMicroUsd:200000}};
 const code=(kind:string,h='b')=>({bucket:`cdk-hnb659fds-assets-${a}-us-east-1`,key:`scientific-v2/${kind}/${h.repeat(64)}.zip`,versionId:'fixture-'+h,sha256Base64:Buffer.from(h.repeat(64),'hex').toString('base64')});
 const update=launchingDispatcherUpdateV2(pins,f.grant,f.plan,code('launching-dispatcher'));
 const baseline:any={Metadata:{preserve:true},Resources:{...scientificLaunchResourcesV2(f.grant,f.plan,code('controller')),
 ScientificV2DispatcherFunction:{Type:'AWS::Lambda::Function',Properties:{FunctionName:'adaptive-rho-dev-scientific-dispatcher',Code:update.Code,Environment:update.Environment}},
 ScientificV2DispatcherRole:{Type:'AWS::IAM::Role',Properties:{Policies:[{PolicyName:'Existing',PolicyDocument:{unchanged:true}},{PolicyName:'StartBoundedScientificLaunch',PolicyDocument:update.policyAddition}]}},
 ScientificV2LaunchingDispatcherVersion:update.newVersion,Other:{Type:'Custom::Untouched'}}};
 const grant={...f.grant,controllerArn:f.grant.controllerArn.replace(/:1$/,':2'),workflowArn:f.grant.workflowArn.replace(/:1$/,':2'),deadline:9000};
 const nextPins={...pins,dispatcherArn:pins.dispatcherArn.replace(/:2$/,':3')};
 const run=(b=baseline,g=grant)=>refreshLaunchExecutionV2(b,hash(b),g,f.plan,nextPins,code('controller','c'),code('launching-dispatcher','d'),100);
 return {baseline,grant,run,f};
}
test('refresh has only five explicit modifications, two additions and one retained implicit workflow version replacement',()=>{
 const f=fixture(),before=structuredClone(f.baseline),r=f.run();assert.deepEqual(f.baseline,before);
 const changed=Object.keys(before.Resources).filter(k=>hash(before.Resources[k])!==hash(r.template.Resources[k]));
 assert.deepEqual(changed.sort(),r.modified.sort());assert.equal(r.added.length,2);
 assert.deepEqual(r.implicitRetainedReplacement,['ScientificV2LaunchWorkflowVersion']);
 for(const id of ['ScientificV2ControllerVersion','ScientificV2LaunchingDispatcherVersion','ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB','ScientificV2LaunchWorkflowVersion','Other'])assert.deepEqual(r.template.Resources[id],before.Resources[id]);
 assert.throws(()=>f.run(r.template));
});
test('refresh rejects scope, plan, version, policy or retention drift',()=>{
 const f=fixture();assert.throws(()=>f.run(f.baseline,{...f.grant,otherServicesMicroUsd:20000}));
 assert.throws(()=>f.run(f.baseline,{...f.grant,workflowArn:f.grant.workflowArn.replace(/:2$/,':3')}));
 for(const mutate of [(b:any)=>b.Resources.ScientificV2LaunchWorkflowVersion.UpdateReplacePolicy='Delete',(b:any)=>b.Resources.ScientificV2DispatcherRole.Properties.Policies.pop()]){
  const b=structuredClone(f.baseline);mutate(b);assert.throws(()=>f.run(b));
 }
});
test('parent intrinsic fragments preserve gate and update exactly six version bindings',()=>{
 const old='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:2',next=old.replace(/:2$/,':3');
 const definition={'Fn::Join':['',[JSON.stringify(Array.from({length:6},()=>({FunctionName:old}))),{'Fn::GetAtt':['Gate','Arn']}]]};
 const result=refreshLaunchParentTransportV2(definition,hash(definition),old,next);
 assert.deepEqual(result['Fn::Join'][1][1],definition['Fn::Join'][1][1]);assert.equal(JSON.stringify(result).includes(old),false);
 assert.throws(()=>refreshLaunchParentTransportV2({FunctionName:old},hash({FunctionName:old}),old,next));
});
test('positive workflow versions accepted; aliases, unqualified, zero and cross-account denied',()=>{
 const f=fixture();assert.doesNotThrow(()=>priceLaunchAdmissionV2(f.grant));
 for(const arn of [f.grant.workflowArn.replace(/:2$/,':0'),f.grant.workflowArn.replace(/:2$/,':latest'),f.grant.workflowArn.replace(/:2$/,''),f.grant.workflowArn.replace('000000000000','111111111111')])assert.throws(()=>priceLaunchAdmissionV2({...f.grant,workflowArn:arn}));
});
test('controller version two rejects a stale invocation before constructing AWS clients',async()=>{
 const f=fixture();let clients=0;
 const host=makeScientificControllerHostV2(f.grant,(()=>{clients++;throw Error('must not create clients');}) as any);
 await assert.rejects(host({}, {invokedFunctionArn:f.f.grant.controllerArn,functionVersion:'1',getRemainingTimeInMillis:()=>30000} as any));
 assert.equal(clients,0);
});
test('recorded redacted B2 control template preserves 95 resources and all intrinsic references',()=>{
 const baseline=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/launch-b1-edfd6de3-61a9-4ce8-9cce-96f822fb6e9e/ControlPlane.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 const old='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:2',next=old.replace(/:2$/,':3');
 const result=refreshLaunchControlV2(baseline,hash(baseline),old,next);
 assert.equal(Object.keys(result.template.Resources).length,97);
 for(const id of Object.keys(baseline.Resources))if(!result.modified.includes(id))assert.deepEqual(result.template.Resources[id],baseline.Resources[id]);
 const before=baseline.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1];
 const after=result.template.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1];
 assert.deepEqual(after.filter((v:any)=>typeof v!=='string'),before.filter((v:any)=>typeof v!=='string'));
 assert.throws(()=>refreshLaunchControlV2(result.template,hash(result.template),old,next));
});
test('window proposal preserves 24h cap, minimum launch margin and UTC billing month',()=>{
 const now=Date.parse('2026-09-15T10:00:00Z')/1000,p=proposeScientificRegistrationWindowV2(now);
 assert.equal(p.deadline-now,72000);assert.doesNotThrow(()=>reviewScientificRegistrationWindowV2(now,now+86400));
 for(const d of [now,now+86401,now+7199])assert.throws(()=>reviewScientificRegistrationWindowV2(now,d,7200));
 assert.throws(()=>proposeScientificRegistrationWindowV2(Date.parse('2026-09-30T20:00:00Z')/1000));
});
