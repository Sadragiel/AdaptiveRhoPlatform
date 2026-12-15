import test from 'node:test';
import assert from 'node:assert/strict';
import {scientificStagesV2,type ScientificStageV2} from '../lib/scientific-work-contract-v2.js';
import {scientificObservedWorkflowDefinitionV2} from '../lib/scientific-observed-workflow-v2.js';
import {scientificAdaptiveWorkflowDefinitionV2} from '../lib/scientific-adaptive-workflow-v2.js';
const queues=Object.fromEntries(scientificStagesV2.map(s=>[s,'synthetic-'+s])) as Record<ScientificStageV2,string>,
 gate='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-gate:1',
 dispatcher='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:1',
 adaptive={launchArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-launch:1',
 completionGateArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1',executionTimeoutSeconds:900};
test('explicit opt-in keeps four upstream stages/cancellation unchanged and removes legacy execution/reduction dispatch',()=>{
 const legacy=scientificObservedWorkflowDefinitionV2(queues,gate,dispatcher),snapshot=JSON.stringify(legacy),candidate=scientificAdaptiveWorkflowDefinitionV2(queues,gate,dispatcher,adaptive);
 for(const [name,value]of Object.entries(legacy.States))if(!['DispatchExecution','VerifyExecution','DispatchReduction','VerifyReduction'].includes(name))assert.deepEqual(candidate.States[name],value);
 assert.equal(JSON.stringify(scientificObservedWorkflowDefinitionV2(queues,gate,dispatcher)),snapshot);
 for(const name of ['VerifyExecution','DispatchReduction','VerifyReduction'])assert.equal(candidate.States[name],undefined);
 const d=candidate.States.DispatchExecution;assert.equal(d.Resource,'arn:aws:states:::lambda:invoke.waitForTaskToken');
 assert.equal(d.Parameters.FunctionName,adaptive.launchArn);assert.equal(d.Parameters.Payload.work.task_class,'execution');
 assert.equal(d.Parameters.Payload.work['task_token.$'],'$$.Task.Token');assert.equal(d.ResultPath,'$.adaptivePair');
 assert.deepEqual(d.Retry,[{ErrorEquals:['Lambda.ServiceException','Lambda.AWSLambdaException','Lambda.SdkClientException','Lambda.TooManyRequestsException'],IntervalSeconds:2,BackoffRate:2,MaxAttempts:3}]);
 assert.equal(candidate.States.VerifyAdaptivePair.Parameters.FunctionName,adaptive.completionGateArn);
 assert.equal(candidate.States.CheckAdaptivePair.Default,'Cancel');assert.equal(candidate.States.InstallAdaptivePair.Next,'Succeeded');
 assert.equal(candidate.States.InstallAdaptivePair.Parameters.results['execution.$'],'$.adaptivePair.execution');
 assert.equal(candidate.States.InstallAdaptivePair.Parameters.results['reduction.$'],'$.adaptivePair.reduction');
});
test('all graph edges exist, every state reachable, only dispatch has bounded service retry, no loops/ECS/queues in adaptive tail',()=>{
 const d=scientificAdaptiveWorkflowDefinitionV2(queues,gate,dispatcher,adaptive),seen=new Set<string>(),stack=new Set<string>();
 const visit=(key:string)=>{assert.ok(d.States[key],key);assert.ok(!stack.has(key),'cycle');if(seen.has(key))return;seen.add(key);stack.add(key);
  const s=d.States[key];if(key==='DispatchExecution')assert.deepEqual(s.Retry,[{ErrorEquals:['Lambda.ServiceException','Lambda.AWSLambdaException','Lambda.SdkClientException','Lambda.TooManyRequestsException'],IntervalSeconds:2,BackoffRate:2,MaxAttempts:3}]);else assert.equal(s.Retry,undefined);
  for(const target of [s.Next,s.Default,...(s.Catch??[]).map((c:any)=>c.Next),...(s.Choices??[]).map((c:any)=>c.Next)].filter(Boolean))visit(target);stack.delete(key);};
 visit(d.StartAt);assert.equal(seen.size,Object.keys(d.States).length);
 const tail=JSON.stringify(['DispatchExecution','VerifyAdaptivePair','CheckAdaptivePair','InstallAdaptivePair'].map(s=>d.States[s]));
 assert.ok(!tail.includes('runTask')&&!tail.includes('sendMessage')&&!tail.includes('DispatchReduction'));
});
for(const[name,change]of Object.entries({unqualified:{launchArn:adaptive.launchArn.slice(0,-2)},wrongAccount:{completionGateArn:adaptive.completionGateArn.replace('000000000000','111111111111')},
 newline:{launchArn:adaptive.launchArn+'\n'},arbitraryFunction:{launchArn:dispatcher},unbounded:{executionTimeoutSeconds:3601},zero:{executionTimeoutSeconds:0},extra:{fund:true}}))
 test('workflow refuses '+name,()=>assert.throws(()=>scientificAdaptiveWorkflowDefinitionV2(queues,gate,dispatcher,{...adaptive,...change})));
