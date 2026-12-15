import assert from 'node:assert/strict';
import test from 'node:test';
import { InterruptionAws } from '../scripts/support/interruption-aws.js';
import { interruptOnce, InterruptScope } from '../scripts/support/interruption-guard.js';
function fixture() {
  const scope: InterruptScope = { experimentId:'step14b-interrupt-local',configurationHash:`sha256:${'a'.repeat(64)}`,
    envelopeHash:'b'.repeat(64),imageDigest:`sha256:${'c'.repeat(64)}`,
    clusterArn:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    taskDefinitionArn:'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:5' };
  const token='11111111-2222-3333-4444-555555555555';
  const arn=scope.clusterArn.replace(':cluster/',':task/')+'/'+ 'd'.repeat(32);
  const state={kind:'ADMISSION',envelope_hash:scope.envelopeHash,starts:2,active:2,cancelled:false,
    admission:{work:{experimentId:scope.experimentId,configurationHash:scope.configurationHash},
      clusterArn:scope.clusterArn,envelope:{imageDigest:scope.imageDigest,maxTaskStarts:3,maxConcurrentTasks:2},deadline:1900}};
  const slot={pk:`ADMISSION#${scope.experimentId}`,sk:`LAUNCH#${token}`,token,status:'RESERVED',
    envelope_hash:scope.envelopeHash,partition_index:0,task_arn:arn};
  const task={taskArn:arn,clusterArn:scope.clusterArn,taskDefinitionArn:scope.taskDefinitionArn,startedBy:token,
    lastStatus:'RUNNING',desiredStatus:'RUNNING',containers:[{name:'worker',image:`000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${scope.imageDigest}`}],
    tags:Object.entries({ExperimentId:scope.experimentId,ConfigurationHash:scope.configurationHash,
      EnvelopeHash:scope.envelopeHash,LaunchToken:token}).map(([key,value])=>({key,value}))};
  const events:string[]=[]; let intent:any,deny='',uncertain=false,paged=false,status='RUNNING';
  function record(c:any){const n=c.constructor.name;events.push(n);if(n===deny)throw Object.assign(new Error('synthetic'),{name:'AccessDeniedException'});return n;}
  const ddb={async send(c:any){const n=record(c),i=c.input;assert.equal(i.TableName,'adaptive-rho-dev-control-metadata');
    if(n==='GetCommand') {assert.ok(!i.Key.pk.startsWith('CALLBACK#'));
      if(i.Key.sk==='STATE')return{Item:state}; if(i.Key.sk==='INJECTION#ONCE')return{Item:intent};
      assert.equal(i.Key.sk,`WORK#jobs/execution/${scope.experimentId}/${scope.configurationHash.slice(7)}#PARTITION#0`);
      return{Item:{status:'RUNNING',lease_expires:1060}};}
    if(n==='QueryCommand')return{Items:[slot],...(paged?{LastEvaluatedKey:{pk:'more'}}:{})};
    if(n==='PutCommand'){assert.equal(i.ConditionExpression,'attribute_not_exists(pk)');
      if(intent)throw Object.assign(new Error('exists'),{name:'ConditionalCheckFailedException'});
      intent=i.Item;if(uncertain)throw new Error('write response lost');return{};}
    assert.equal(n,'UpdateCommand');
    if(i.Key.sk==='INJECTION#ONCE')intent.stop_acknowledged_at=i.ExpressionAttributeValues[':now'];
    else state.cancelled=true;
    return{};}};
  const ecs={async send(c:any){const n=record(c);assert.equal(c.input.cluster,scope.clusterArn);
    if(n==='DescribeTasksCommand'){assert.deepEqual(c.input.tasks,[arn]);assert.deepEqual(c.input.include,['TAGS']);return{tasks:[task]};}
    assert.equal(n,'StopTaskCommand');assert.equal(c.input.task,arn);return{};}};
  const sfn={async send(c:any){const n=record(c);assert.ok(c.input.executionArn.endsWith(':'+scope.experimentId));
    if(n==='DescribeExecutionCommand')return{status};assert.equal(n,'StopExecutionCommand');return{};}};
  const restart=()=>new InterruptionAws(scope,ddb,ecs,sfn,()=>1000);
  return {scope,events,state,task,restart,setDeny(v:string){deny=v;},setUncertain(){uncertain=true;},setPaged(){paged=true;},setStatus(v:string){status=v;}};
}
test('AWS adapter builds exact snapshot and durable conditional intent before stop',async()=>{
  const f=fixture();assert.equal(await interruptOnce(f.scope,f.restart(),()=>1000),'stop-requested');
  assert.ok(f.events.indexOf('PutCommand')<f.events.indexOf('StopTaskCommand'));
  assert.ok(f.events.indexOf('StopTaskCommand')<f.events.indexOf('UpdateCommand'));
  assert.equal(await interruptOnce(f.scope,f.restart(),()=>1000),'already-claimed');
  assert.equal(f.events.filter(x=>x==='StopTaskCommand').length,1);
});
test('uncertain journal write is surfaced; durable read after restart prevents stop',async()=>{
  const f=fixture();f.setUncertain();await assert.rejects(interruptOnce(f.scope,f.restart(),()=>1000),/write response lost/);
  assert.equal(await interruptOnce(f.scope,f.restart(),()=>1000),'already-claimed');assert.ok(!f.events.includes('StopTaskCommand'));
});
test('AccessDenied at each adapter boundary stops further calls',async()=>{
  for(const action of ['GetCommand','QueryCommand','DescribeExecutionCommand','DescribeTasksCommand','PutCommand','StopTaskCommand','UpdateCommand']){
    const f=fixture();f.setDeny(action);await assert.rejects(interruptOnce(f.scope,f.restart(),()=>1000),{name:'AccessDeniedException'});
    assert.equal(f.events.at(-1),action);
  }
});
test('foreign task and incomplete inventory fail before intent or mutation',async()=>{
  const f=fixture();f.task.startedBy='foreign';await assert.rejects(f.restart().inspect());assert.ok(!f.events.includes('PutCommand'));
  const g=fixture();g.setPaged();await assert.rejects(g.restart().inspect(),/incomplete/);assert.ok(!g.events.includes('DescribeTasksCommand'));
});
test('cleanup preserves success and otherwise latches before scoped stops',async()=>{
  const f=fixture();f.setStatus('SUCCEEDED');assert.equal(await f.restart().cleanupPass(),'success-preserved');
  assert.ok(!f.events.some(x=>['UpdateCommand','StopTaskCommand','StopExecutionCommand'].includes(x)));
  const g=fixture();assert.equal(await g.restart().cleanupPass(),'cleanup-requested');
  assert.ok(g.events.indexOf('UpdateCommand')<g.events.indexOf('StopTaskCommand'));
  assert.ok(g.events.indexOf('StopTaskCommand')<g.events.indexOf('StopExecutionCommand'));
});
test('cleanup AccessDenied does not proceed to workflow stop or other calls',async()=>{
  const f=fixture();f.setDeny('StopTaskCommand');await assert.rejects(f.restart().cleanupPass(),{name:'AccessDeniedException'});
  assert.equal(f.events.at(-1),'StopTaskCommand');assert.ok(f.state.cancelled);
});
