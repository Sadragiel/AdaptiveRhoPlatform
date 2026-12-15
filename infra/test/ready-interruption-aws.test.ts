import assert from 'node:assert/strict';
import test from 'node:test';
import { ReadyInterruptionAws } from '../scripts/support/ready-interruption-aws.js';
import { interruptReadyOnce, readySpecHash } from '../scripts/support/ready-interruption-guard.js';

function fixture() {
  const scope = { experimentId:'step14b-interrupt-ready-20260911',
    configurationHash:'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b',
    imageDigest:'sha256:67909c689d9a0b8e0329c51ea9495602925bb1da94aa27bd1dc0c1b5f8d02e0f',
    envelopeHash:'b'.repeat(64),clusterArn:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    taskDefinitionArn:'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:6' };
  const owner='11111111-2222-3333-4444-555555555555', arn=scope.clusterArn.replace(':cluster/',':task/')+'/'+ 'd'.repeat(32);
  const lease={owner,fence:1,status:'RUNNING',lease_expires:1060};
  const ready={kind:'INTERRUPTION_READY_V1',configuration_hash:scope.configurationHash,owner,fence:1,
    spec_sha256:readySpecHash,ready_at:990,window_end:1110};
  let intent:any, fail='', uncertain=false, now=1000, slow=false;
  const events:string[]=[];
  const record=(name:string)=>{events.push(name);if(name===fail)throw Object.assign(new Error('synthetic'),{name:'AccessDeniedException'});};
  const ddb={async send(c:any){const i=c.input, name=c.constructor.name;record(name);
    assert.equal(i.TableName,'adaptive-rho-dev-control-metadata');
    if(name==='GetCommand') {
      assert.ok([`ADMISSION#${scope.experimentId}`,`EXPERIMENT#${scope.experimentId}`].includes(i.Key.pk));
      assert.equal(i.ConsistentRead,true);
      if(i.Key.sk==='STATE')return{Item:{kind:'ADMISSION',envelope_hash:scope.envelopeHash,starts:2,active:2,cancelled:false,
        admission:{work:{experimentId:scope.experimentId,configurationHash:scope.configurationHash},clusterArn:scope.clusterArn,
          envelope:{imageDigest:scope.imageDigest,maxTaskStarts:3,maxConcurrentTasks:2},deadline:1900}}};
      if(i.Key.sk==='INJECTION#ONCE')return{Item:intent};
      if(i.Key.sk==='INTERRUPTION#READY#0')return{Item:ready};
      assert.equal(i.Key.sk,`WORK#jobs/execution/${scope.experimentId}/${scope.configurationHash.slice(7)}#PARTITION#0`);
      return{Item:lease};
    }
    if(name==='QueryCommand')return{Items:[{pk:`ADMISSION#${scope.experimentId}`,sk:`LAUNCH#${owner}`,token:owner,
      status:'RESERVED',envelope_hash:scope.envelopeHash,partition_index:0,task_arn:arn}]};
    if(name==='PutCommand'){
      assert.equal(i.ConditionExpression,'attribute_not_exists(pk)');
      if(intent)throw Object.assign(new Error('exists'),{name:'ConditionalCheckFailedException'});
      intent={...i.Item};return{};
    }
    assert.equal(name,'UpdateCommand');
    if(i.UpdateExpression==='SET stop_requested_at = :now'){
      assert.match(i.ConditionExpression,/attribute_not_exists\(stop_requested_at\)/);
      if(intent.stop_requested_at!==undefined)throw Object.assign(new Error('exists'),{name:'ConditionalCheckFailedException'});
      intent.stop_requested_at=i.ExpressionAttributeValues[':now'];if(slow)now+=6;
    }else{assert.match(i.ConditionExpression,/stop_requested_at = :requested/);intent.stop_acknowledged_at=i.ExpressionAttributeValues[':now'];}
    return{};
  }};
  const ecs={async send(c:any){record(c.constructor.name);
    if(c.constructor.name==='StopTaskCommand'){if(uncertain)throw new Error('response lost');return{};}
    assert.equal(c.constructor.name,'DescribeTasksCommand');
    return{tasks:[{taskArn:arn,clusterArn:scope.clusterArn,taskDefinitionArn:scope.taskDefinitionArn,startedBy:owner,
      lastStatus:'RUNNING',desiredStatus:'RUNNING',containers:[{name:'worker',image:`000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${scope.imageDigest}`}],
      tags:Object.entries({ExperimentId:scope.experimentId,ConfigurationHash:scope.configurationHash,EnvelopeHash:scope.envelopeHash,LaunchToken:owner}).map(([key,value])=>({key,value}))}]};
  }};
  const sfn={async send(c:any){record(c.constructor.name);assert.equal(c.constructor.name,'DescribeExecutionCommand');return{status:'RUNNING'};}};
  const restart=()=>new ReadyInterruptionAws(scope,ddb,ecs,sfn,()=>now);
  return{scope,lease,ready,events,arn,restart,clock:()=>now,intent:()=>intent,
    deny(v:string){fail=v;},loseResponse(){uncertain=true;},slowJournal(){slow=true;}};
}
test('ready AWS adapter reads real row shapes and journals request before stop/ack',async()=>{
  const f=fixture();const snapshot=await f.restart().inspect();assert.equal(snapshot.leaseFence,1);assert.equal(snapshot.ready?.spec_sha256,readySpecHash);
  assert.equal(await interruptReadyOnce(f.scope,f.restart(),f.clock),'stop-requested');
  assert.ok(f.events.indexOf('PutCommand')<f.events.indexOf('UpdateCommand'));
  assert.ok(f.events.indexOf('UpdateCommand')<f.events.indexOf('StopTaskCommand'));
  assert.equal(f.intent().stop_requested_at,1000);assert.equal(f.intent().stop_acknowledged_at,1000);
  assert.equal(await interruptReadyOnce(f.scope,f.restart(),f.clock),'already-claimed');
  await assert.rejects(f.restart().stop(f.arn),/never retry/);
  assert.equal(f.events.filter(x=>x==='StopTaskCommand').length,1);
});
test('uncertain stop leaves request but no acknowledgement and cannot repeat',async()=>{
  const f=fixture();f.loseResponse();await assert.rejects(interruptReadyOnce(f.scope,f.restart(),f.clock),/response lost/);
  assert.equal(f.intent().stop_requested_at,1000);assert.equal(f.intent().stop_acknowledged_at,undefined);
  await assert.rejects(f.restart().stop(f.arn),/never retry/);
  assert.equal(f.events.filter(x=>x==='StopTaskCommand').length,1);
});
test('replacement owner/fence and slow journal cannot authorize injection',async()=>{
  const f=fixture();f.lease.fence=2;assert.equal(await interruptReadyOnce(f.scope,f.restart(),f.clock),'inconclusive');
  assert.ok(!f.events.includes('PutCommand'));
  const g=fixture();g.slowJournal();await assert.rejects(interruptReadyOnce(g.scope,g.restart(),g.clock),/journal became stale/);
  assert.ok(!g.events.includes('StopTaskCommand'));assert.equal(g.intent().stop_requested_at,1000);
});
test('ready AWS AccessDenied aborts at each boundary without subsequent calls',async()=>{
  for(const action of ['GetCommand','QueryCommand','DescribeExecutionCommand','DescribeTasksCommand','PutCommand','UpdateCommand','StopTaskCommand']){
    const f=fixture();f.deny(action);await assert.rejects(interruptReadyOnce(f.scope,f.restart(),f.clock),{name:'AccessDeniedException'});
    assert.equal(f.events.at(-1),action);
  }
});
