import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scientificCompletionEcsV2} from '../lib/scientific-completion-ecs-v2.js';
import {createScientificCompletionRuntimeV2} from '../lib/scientific-completion-runtime-v2.js';
const account='000000000000',cluster=`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,arn=`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/`+'a'.repeat(32);
test('ECS observation accepts running as pending-capable but verifies stopped container and failures',async()=>{
 const task:any={taskArn:arn,clusterArn:cluster,lastStatus:'RUNNING'};let fail=false,calls=0;
 const client:any={config:{maxAttempts:async()=>1,region:async()=>'us-east-1'},send:async()=>{calls++;return {tasks:[task],failures:fail?[{reason:'denied'}]:[]};}};
 const observe=scientificCompletionEcsV2(client,account),signal=new AbortController().signal;
 assert.equal((await observe(arn,signal)).lastStatus,'RUNNING');task.lastStatus='STOPPED';await assert.rejects(observe(arn,signal));
 task.containers=[{name:'worker',lastStatus:'STOPPED',exitCode:0}];assert.equal((await observe(arn,signal)).exitCode,0);
 task.containers[0].exitCode=1;assert.equal((await observe(arn,signal)).exitCode,1);
 fail=true;await assert.rejects(observe(arn,signal));const before=calls;await assert.rejects(observe('foreign',signal));assert.equal(calls,before);
 client.send=async()=>{throw Error('AccessDenied');};await assert.rejects(observe(arn,signal),/AccessDenied/);
});
test('runtime pins observed versions, rejects drift and closes without AWS calls',async()=>{
 const h='sha256:'+'a'.repeat(64),c={account,campaignId:'v2-runtime',configurationHash:h,grantHash:h,executionArn:`arn:aws:states:us-east-1:${account}:execution:parent:run`,parentDeadline:1000,campaignDeadline:1000,
 finalizerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:2`,companionVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:1`};
 assert.throws(()=>createScientificCompletionRuntimeV2({...c,finalizerArn:c.finalizerArn.replace(/:2$/,':1')},()=>100));
 assert.throws(()=>createScientificCompletionRuntimeV2({...c,parentDeadline:99},()=>100));
 const runtime=createScientificCompletionRuntimeV2(c,()=>100);runtime.close();await assert.rejects(runtime.handoff('','generation',new AbortController().signal),/closed/);
});
