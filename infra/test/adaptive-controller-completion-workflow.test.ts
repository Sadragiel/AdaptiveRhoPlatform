import test from 'node:test';
import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {adaptiveControllerCompletionWorkflow} from '../lib/adaptive-controller-completion-workflow.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
const schedule={intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:900},completion={
 functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1',parentCampaign:'v2-parent-fixture',timeoutSeconds:120};
const evaluate=(raw:string,states:any)=>jsonata(raw.slice(2,-2)).evaluate({}, {states});
test('finite tick graph invokes completion only after completed and contains no retry',async()=>{
 const f=await controllerFixture(),x=adaptiveControllerCompletionWorkflow(f.scope,f.scopeHash,schedule,completion),states=x.definition.States;
 for(let i=0;i<f.scope.maximumTicks;i++)assert.equal(states['Inspect'+i].Choices[0].Next,'CompleteAdaptive');
 const visit=(name:string,prior=new Set<string>()):number=>{assert.ok(!prior.has(name));const p=new Set([...prior,name]),s=states[name];assert.ok(s);assert.equal(s.Retry,undefined);
  const next=[...(s.Next?[s.Next]:[]),...(s.Default?[s.Default]:[]),...(s.Choices??[]).map((c:any)=>c.Next),...(s.Catch??[]).map((c:any)=>c.Next)];
  return 1+(next.length?Math.max(...next.map(n=>visit(n,p))):0);};
 assert.ok(visit(x.definition.StartAt)<=x.bounds.maximumTransitions);assert.equal(Object.values(states).filter(s=>s.Type==='Task').length,f.scope.maximumTicks+1);
 assert.equal(x.bounds.launchAuthorized,false);assert.equal(x.bounds.requiresExecutionDataLoggingDisabled,true);
 assert.ok(!JSON.stringify(states.Tick0).includes('task_token'));
});
test('completion reads original capability, validates response and outputs no token',async()=>{
 const f=await controllerFixture(),t=adaptiveControllerCompletionWorkflow(f.scope,f.scopeHash,schedule,completion).definition.States.CompleteAdaptive,
  work={experiment_id:completion.parentCampaign,task_token:'SYNTHETIC_CAPABILITY'},
  ctx:any={input:{status:'completed'},context:{Execution:{Id:f.scope.executionArn,Input:{work}},State:{RetryCount:0}},
   result:{ExecutedVersion:'1',Payload:{schemaVersion:'14B.adaptive-host-completed.1',experimentId:completion.parentCampaign,completionHash:'sha256:'+'a'.repeat(64),callbackAcknowledged:true,task_token:'SHOULD_NOT_ECHO'}}};
 assert.deepEqual(await evaluate(t.Arguments.Payload.work,ctx),work);
 const gate=t.Arguments.FunctionName.replace(' < 2000,',' < 9007199254740991,');assert.equal(await evaluate(gate,ctx),completion.functionArn);
 const result=await evaluate(t.Output,ctx);assert.ok(!JSON.stringify(result).includes('SHOULD_NOT_ECHO'));assert.equal(result.schemaVersion,'14B.adaptive-controller-completed.1');
 for(const mutate of [(x:any)=>x.context.Execution.RedriveCount=1,(x:any)=>x.context.State.RetryCount=1,(x:any)=>x.context.Execution.Id+='other']){
  const bad=structuredClone(ctx);mutate(bad);await assert.rejects(evaluate(gate,bad));}
 for(const mutate of [(x:any)=>x.context.Execution.Input.work.experiment_id='v2-other',(x:any)=>delete x.context.Execution.Input.work.task_token]){
  const bad=structuredClone(ctx);mutate(bad);await assert.rejects(evaluate(t.Arguments.Payload.work,bad));}
 for(const mutate of [(x:any)=>x.result.ExecutedVersion='2',(x:any)=>x.result.Payload.callbackAcknowledged=false,(x:any)=>x.result.Payload.completionHash='latest']){
  const bad=structuredClone(ctx);mutate(bad);await assert.rejects(evaluate(t.Output,bad));}
});
test('completion workflow refuses unknown function, parent, timeout and insufficient lifetime',async()=>{
 const f=await controllerFixture();for(const c of [{...completion,extra:true},{...completion,functionArn:completion.functionArn.slice(0,-2)},
  {...completion,parentCampaign:'other'},{...completion,timeoutSeconds:126}])assert.throws(()=>adaptiveControllerCompletionWorkflow(f.scope,f.scopeHash,schedule,c));
 assert.throws(()=>adaptiveControllerCompletionWorkflow(f.scope,f.scopeHash,{...schedule,workflowTimeoutSeconds:200},completion));
});
