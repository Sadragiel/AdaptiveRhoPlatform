import {test} from 'node:test';import assert from 'node:assert/strict';import jsonata from 'jsonata';
import {scientificObserverWorkflowV2} from '../lib/scientific-observer-workflow-v2.js';
import {makeScientificObserverV2} from '../lib/scientific-observer-handler-v2.js';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
const arn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:1',d=scientificObserverWorkflowV2(arn);
async function evaluate(s:string,states:any){const e=jsonata(s.slice(2,-2).trim());e.assign('millis',()=>100000);return e.evaluate({}, {states});}
test('observer initializes counter, enforces deadline and attempt cap at actual call',async()=>{
 const context={Execution:{Id:'test'},State:{RetryCount:0}},input={attempt:0,request:{parentDeadline:900,campaignDeadline:900}};
 assert.equal(await evaluate(d.States.Observe.Arguments.FunctionName,{input,context}),arn);
 for(const bad of [{...input,attempt:64},{...input,request:{parentDeadline:369,campaignDeadline:900}}])await assert.rejects(evaluate(d.States.Observe.Arguments.FunctionName,{input:bad,context}));
 await assert.rejects(evaluate(d.States.Observe.Arguments.FunctionName,{input,context:{...context,Execution:{Id:'test',RedriveCount:1}}}));
 const init=await evaluate(d.States.Initialize.Output,{input:{attempt:63}});assert.equal(init.attempt,0);
 assert.equal(d.TimeoutSeconds,660);assert.equal(d.States.Wait.Seconds,10);assert.ok(!('Retry' in d.States.Observe));
});
test('observer only hands off, never reports scientific completion or exposes token in terminal result',async()=>{
 const input={request:{body:'sensitive'},attempt:63};
 const result={ExecutedVersion:'1',Payload:{status:'PENDING'}};
 const next=await evaluate(d.States.Observe.Output,{input,result});assert.equal(next.attempt,64);
 assert.equal(await evaluate(d.States.Check.Choices[0].Condition,{input:{...next,request:{parentDeadline:900,campaignDeadline:900}}}),false);
 await assert.rejects(evaluate(d.States.Observe.Output,{input,result:{...result,ExecutedVersion:'2'}}));
 assert.deepEqual(d.States.HandedOff.Output,{handoff_started:true});
 assert.throws(()=>scientificObserverWorkflowV2(arn.replace(':1',':latest')));
});

function pollingFixture(){
 const hash='sha256:'+'a'.repeat(64),campaignId='v2-observer-polling',account='000000000000';
 const request={body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:campaignId,configuration_hash:hash,dependencies:[],task_token:'private-test-token'}),stage:'generation',executionArn:`arn:aws:states:us-east-1:${account}:execution:parent:run`,parentDeadline:900,campaignDeadline:1000};
 const config:any={account,campaignId,configurationHash:hash,executionArn:request.executionArn,parentDeadline:900,campaignDeadline:1000};
 const context:any={invokedFunctionArn:arn,getRemainingTimeInMillis:()=>30000};let calls=0,closed=0;
 const handler=makeScientificObserverV2(async()=>config,(()=>({handoff:async()=>({status:++calls<3?'PENDING':'STARTED'}),close:()=>{closed++;}})) as any);
 return {request,handler,context,counts:()=>({calls,closed})};
}
test('recorded deployed observer reproduces exact second-poll shape failure without AWS',async()=>{
 const path=resolve(__dirname,'../../artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/deployment-recovery/ExecutionPlane.redacted.json');
 const deployed=JSON.parse(readFileSync(path,'utf8')).Resources.ScientificV2ObserverWorkflow.Properties.Definition;
 const f=pollingFixture();let input=await evaluate(deployed.States.Initialize.Output,{input:f.request});
 const response=await f.handler(await evaluate(deployed.States.Observe.Arguments.Payload,{input}),f.context);
 // The frozen deployed workflow binds observer version2; the local handler
 // fixture tests its wire contract, not an AWS invocation or version substitution.
 input=await evaluate(deployed.States.Observe.Output,{input,result:{ExecutedVersion:'2',Payload:response}});
 const second=await evaluate(deployed.States.Observe.Arguments.Payload,{input});assert.equal(second.status,'PENDING');
 await assert.rejects(f.handler(second,f.context),/scientific observation unconfirmed/);assert.deepEqual(f.counts(),{calls:1,closed:1});
});
test('actual JSONata loop passes only request and attempt to real handler through repeated PENDING',async()=>{
 const f=pollingFixture();let input=await evaluate(d.States.Initialize.Output,{input:f.request});
 for(let attempt=0;attempt<3;attempt++){
  const payload=await evaluate(d.States.Observe.Arguments.Payload,{input});assert.deepEqual(Object.keys(payload).sort(),['attempt','request']);assert.equal(payload.attempt,attempt);
  const response=await f.handler(payload,f.context);input=await evaluate(d.States.Observe.Output,{input,result:{ExecutedVersion:'1',Payload:response}});
  assert.equal(await evaluate(d.States.Result.Choices[0].Condition,{input}),attempt===2);
  assert.equal(input.status,attempt===2?'STARTED':'PENDING');
 }
 assert.deepEqual(f.counts(),{calls:3,closed:3});assert.equal(input.attempt,3);
});
