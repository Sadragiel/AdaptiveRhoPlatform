import {test} from 'node:test';import assert from 'node:assert/strict';import jsonata from 'jsonata';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
import {scientificLaunchResourcesV2,scientificLaunchPoliciesV2,launchingDispatcherUpdateV2} from '../lib/scientific-launch-resources-v2.js';
import {patchLaunchExecutionTemplateV2,patchLaunchParentDefinitionV2} from '../lib/scientific-launch-template-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {scientificWorkflowDefinitionV2} from '../lib/scientific-workflow-definition-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function fixture(){const f=launchFixtureV2(),a=f.plan.account;
 const pins={dispatcherArn:f.grant.controllerArn.replace('controller:1','dispatcher:2'),observer:{account:a,campaignId:f.plan.campaignId,configurationHash:f.plan.configurationHash,scopeHash:f.plan.configurationHash,pin:{functionArn:f.grant.controllerArn.replace('controller','validator'),codeHash:f.plan.configurationHash},observerPlan:f.grant.observerPlan,availableMicroUsd:200000}};
 const code=(kind:string)=>({bucket:`cdk-hnb659fds-assets-${a}-us-east-1`,key:`scientific-v2/${kind}/${'b'.repeat(64)}.zip`,versionId:'fixture-zip-v1',sha256Base64:Buffer.from('b'.repeat(64),'hex').toString('base64')});
 return {...f,pins,controller:code('controller'),dispatcher:code('launching-dispatcher')};}
test('nine launch resources pin versions and limit runtime grants; no schedule, callback, refill or broad write',()=>{
 const f=fixture(),r=scientificLaunchResourcesV2(f.grant,f.plan,f.controller);assert.equal(Object.keys(r).length,9);
 assert(JSON.stringify(r.ScientificV2ControllerPolicyA.Properties.PolicyDocument).length<=6144);assert(JSON.stringify(r.ScientificV2ControllerPolicyB.Properties.PolicyDocument).length<=6144);assert.equal(r.ScientificV2ControllerRole.Properties.Policies,undefined);
 assert.equal(r.ScientificV2ControllerFunction.Properties.MemorySize,2048);assert.equal(r.ScientificV2ControllerFunction.Properties.Timeout,30);assert.equal(r.ScientificV2ControllerFunction.Properties.ReservedConcurrentExecutions,1);
 const p=scientificLaunchPoliciesV2(f.grant,f.plan);assert.deepEqual(p.launchWorkflow.Statement[0].Resource,f.grant.controllerArn);
 const start=p.dispatcherAddition.Statement.find(s=>s.Action.includes('states:StartExecution'))!;
 assert.equal(start.Resource,f.grant.workflowArn.replace(/:[0-9]+$/,''));
 assert.deepEqual(start.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'],[f.grant.workflowArn.split(':').at(-1)]);
 const controller=JSON.stringify(p.controller);for(const bad of ['states:SendTask','lambda:InvokeFunction','dynamodb:DeleteItem','ecs:StopTask','s3:DeleteObject','iam:CreateRole'])assert(!controller.includes(bad));
 for(const s of p.controller.Statement.filter(s=>s.Action.includes('dynamodb:PutItem')))assert.deepEqual(s.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],[`SCIENTIFIC_CAMPAIGN#${f.plan.campaignId}`]);
 assert.throws(()=>scientificLaunchResourcesV2(f.grant,f.plan,{...f.controller,versionId:'null'}));
 assert.throws(()=>scientificLaunchResourcesV2({...f.grant,plan:{...f.grant.plan,sha256:'sha256:'+'c'.repeat(64)}},f.plan,f.controller));
 const update=launchingDispatcherUpdateV2(f.pins,f.grant,f.plan,f.dispatcher);assert.deepEqual(Object.keys(update.Environment.Variables).sort(),['SCIENTIFIC_DISPATCHER_PINS','SCIENTIFIC_LAUNCH_PINS']);
 assert(Buffer.byteLength(JSON.stringify(update.Environment.Variables))<4096);
});
test('execution patch adds ten resources, changes only dispatcher code/env and appends one policy',()=>{
 const f=fixture(),baseline={Metadata:{preserve:true},Resources:{Unrelated:{Type:'Custom::Retain',Properties:{x:1}},ScientificV2DispatcherFunction:{Type:'AWS::Lambda::Function',Properties:{FunctionName:'adaptive-rho-dev-scientific-dispatcher',Code:{old:1},Environment:{Variables:{old:'pin'}},Timeout:30}},ScientificV2DispatcherRole:{Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-dispatcher',Policies:[{PolicyName:'Existing',PolicyDocument:{old:true}}]}},ScientificV2DispatcherVersion:{Type:'AWS::Lambda::Version',Properties:{old:true}}}};
 const before=structuredClone(baseline),r=patchLaunchExecutionTemplateV2(baseline,hash(baseline),f.grant,f.plan,f.pins,f.controller,f.dispatcher);
 assert.deepEqual(baseline,before);assert.equal(r.added.length,10);assert.deepEqual(r.modified,['ScientificV2DispatcherFunction','ScientificV2DispatcherRole']);assert.deepEqual(r.template.Resources.Unrelated,baseline.Resources.Unrelated);assert.deepEqual(r.template.Resources.ScientificV2DispatcherVersion,baseline.Resources.ScientificV2DispatcherVersion);assert.deepEqual(r.template.Resources.ScientificV2DispatcherRole.Properties.Policies[0],baseline.Resources.ScientificV2DispatcherRole.Properties.Policies[0]);
 assert.throws(()=>patchLaunchExecutionTemplateV2(baseline,'wrong',f.grant,f.plan,f.pins,f.controller,f.dispatcher));assert.throws(()=>patchLaunchExecutionTemplateV2(r.template,hash(r.template),f.grant,f.plan,f.pins,f.controller,f.dispatcher));
});
test('parent patch changes precisely six transports; keeps gate, cancellation, token and ancestors',()=>{
 const f=fixture(),base=scientificWorkflowDefinitionV2(Object.fromEntries(scientificStagesV2.map(s=>[s,'queue-'+s])) as any,'gate');
 const changed=patchLaunchParentDefinitionV2(base,hash(base),f.pins.dispatcherArn).definition;
 for(const [k,s]of Object.entries(base.States)){if(k.startsWith('Dispatch')){assert.deepEqual(changed.States[k].Parameters.Payload.work,s.Parameters.MessageBody);assert.equal(changed.States[k].TimeoutSeconds,900);assert.equal(changed.States[k].Resource,'arn:aws:states:::lambda:invoke.waitForTaskToken');}else assert.deepEqual(changed.States[k],s);}
});
test('JSONata simulation bounds six launches/seven workers, collection calls and transitions',async()=>{
 const f=fixture(),d:any=scientificLaunchWorkflowV2(f.grant.controllerArn);let totalCalls=0,totalStates=0;
 async function run(stage:string,publish:number){let name=d.StartAt,input:any={...f.request,stage,parentDeadline:Math.floor(Date.now()/1000)+900},calls=0,states=0;
  const evaluate=async(x:string,result?:any)=>jsonata(x.slice(2,-2)).evaluate({}, {states:{input,result,context:{Execution:{Id:'fixture',RedriveCount:0},State:{RetryCount:0}}}});
  for(;states<400;states++){const s=d.States[name];if(s.Type==='Succeed'||s.Type==='Fail')return {calls,states,status:s.Type};
   if(s.Type==='Pass')input=await evaluate(s.Output);
   if(s.Type==='Task'){assert.equal(await evaluate(s.Arguments.FunctionName),f.grant.controllerArn);const payload=await evaluate(s.Arguments.Payload);calls++;
    assert.equal(payload.operation,name==='Collect'?'collect':'launch');input=await evaluate(s.Output,{ExecutedVersion:'1',Payload:{status:name==='Collect'?(input.poll===publish?'PUBLISHED':'PENDING'):'LAUNCHED'}});}
   if(s.Type==='Choice'){let target=s.Default;for(const c of s.Choices)if(await evaluate(c.Condition)){target=c.Next;break;}name=target;}else name=s.Next;
  }throw Error('unbounded workflow');}
 for(const stage of scientificStagesV2){const r=await run(stage,47);assert.equal(r.status,'Succeed');totalCalls+=r.calls;totalStates+=r.states;}
 assert.equal(totalCalls,55);assert(totalStates<=300);
 const exhausted=await run('execution',48);assert.equal(exhausted.status,'Fail');assert.equal(exhausted.calls,50);
});
