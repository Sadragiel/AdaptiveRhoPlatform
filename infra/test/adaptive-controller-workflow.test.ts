import test from 'node:test';
import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {controllerFixture} from './fixtures/adaptive-controller.js';
import {adaptiveControllerWorkflow} from '../lib/adaptive-controller-workflow.js';
const options={intervalSeconds:5,taskTimeoutSeconds:125,workflowTimeoutSeconds:900};
async function setup(){const f=await controllerFixture();return {...f,...adaptiveControllerWorkflow(f.scope,f.scopeHash,options)};}
const evaluate=(expr:string,states:any)=>jsonata(expr.slice(2,-2)).evaluate({}, {states});
test('scheduler graph is acyclic and statically bounded with no retries or resource mutation',async()=>{
 const x=await setup(),states=x.definition.States;
 const visit=(name:string,ancestors=new Set<string>()):number=>{assert.ok(!ancestors.has(name));const path=new Set([...ancestors,name]),s=states[name];assert.ok(s);assert.equal(s.Retry,undefined);
  const next=[...(s.Next?[s.Next]:[]),...(s.Default?[s.Default]:[]),...(s.Choices??[]).map((v:any)=>v.Next),...(s.Catch??[]).map((v:any)=>v.Next)];
  return 1+(next.length?Math.max(...next.map(n=>visit(n,path))):0);};
 assert.ok(visit(x.definition.StartAt)<=x.bounds.maximumTransitions);
 const tasks=Object.values(states).filter(s=>s.Type==='Task');assert.equal(tasks.length,x.scope.maximumTicks);
 assert.ok(tasks.every(t=>t.Resource==='arn:aws:states:::lambda:invoke'&&t.Arguments.InvocationType==='RequestResponse'));
 assert.equal(x.bounds.launchAuthorized,false);
});
test('actual JSONata expressions bind execution, redrive, retry, version and response',async()=>{
 const x=await setup(),t=x.definition.States.Tick0;
 // Use a future deadline solely in this expression test; static fixture1000 is past.
 const gate=t.Arguments.FunctionName.replace(' < 2000,',' < 9007199254740991,');
 const states:any={context:{Execution:{Id:x.scope.executionArn},State:{RetryCount:0}},result:{ExecutedVersion:'1',Payload:{schemaVersion:'14B.adaptive-tick-result.1',
  campaign:x.scope.campaign,sequence:0,costEvidenceHash:x.scope.cost.evidenceHash,reservationIsBilledCost:false,estimatedCostMicroUsd:100,status:'progress'}}};
 assert.equal(await evaluate(gate,states),x.scope.functionArn);assert.equal((await evaluate(t.Output,states)).status,'progress');
 for(const mutate of [(s:any)=>s.context.Execution.RedriveCount=1,(s:any)=>s.context.State.RetryCount=1,(s:any)=>s.context.Execution.Id+='other']){
  const s=structuredClone(states);mutate(s);await assert.rejects(evaluate(gate,s));}
 for(const mutate of [(s:any)=>s.result.ExecutedVersion='2',(s:any)=>s.result.Payload.sequence=1,(s:any)=>s.result.Payload.estimatedCostMicroUsd=10001]){
  const s=structuredClone(states);mutate(s);await assert.rejects(evaluate(t.Output,s));}
 assert.equal(await evaluate(x.definition.States.Inspect0.Choices[1].Condition,{input:{status:'draining'}}),true);
 assert.equal(x.definition.States['Inspect'+(x.scope.maximumTicks-1)].Choices.length,1);
});
test('unbounded scheduler settings are rejected locally',async()=>{
 const f=await controllerFixture();for(const change of [{intervalSeconds:0},{taskTimeoutSeconds:126},{workflowTimeoutSeconds:3601},{extra:true}])
  assert.throws(()=>adaptiveControllerWorkflow(f.scope,f.scopeHash,{...options,...change}));
});
