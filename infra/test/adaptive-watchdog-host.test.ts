import assert from 'node:assert/strict';
import test from 'node:test';
import {RunTaskCommand,ListTasksCommand} from '@aws-sdk/client-ecs';
import {GetCommand} from '@aws-sdk/lib-dynamodb';
import {adaptiveWatchdogCredentials,adaptiveWatchdogHostTick,boundedWatchdogClient,parseAdaptiveWatchdogScope,type AdaptiveWatchdogScope} from '../lib/adaptive-watchdog-host.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const pin=(s:unknown)=>contentHash(Buffer.from(JSON.stringify(s)));
async function fixture(){
 const f=await controllerFixture();
 const scope:AdaptiveWatchdogScope={schemaVersion:'14B.adaptive-watchdog-scope.1',cluster:f.scope.runtime.cluster,
  functionArn:`arn:aws:lambda:us-east-1:${'0'.repeat(12)}:function:adaptive-rho-dev-adaptive-watchdog:1`,functionVersion:'1',
  campaigns:[{campaign:f.scope.campaign,grantHash:f.scope.grantHash,initialSessionHash:f.scope.initialSessionHash,runtime:f.scope.runtime}]};
 const calls:any[]=[],config={region:async()=>'us-east-1',maxAttempts:async()=>1};
 const db:any={config,send:async(c:any,o:any)=>{o.abortSignal.throwIfAborted();calls.push(c);if(c.constructor.name==='ScanCommand')return {Items:[]};return {};}};
 const ecs:any={config,send:async(c:any,o:any)=>{o.abortSignal.throwIfAborted();calls.push(c);return {taskArns:[]};}};
 const processor=async()=>{throw Error('no session should invoke controller');};
 return {scope,calls,db,ecs,processor,signal:new AbortController().signal};
}
test('watchdog closed immutable scope validates existing family and numeric Lambda version',async()=>{
 const f=await fixture(),s=f.scope;assert.deepEqual(parseAdaptiveWatchdogScope(Buffer.from(JSON.stringify(s)),pin(s)),s);
 assert.throws(()=>parseAdaptiveWatchdogScope(Buffer.from(JSON.stringify(s)),pin({})),/hash/);
 for(const modify of [(x:any)=>x.extra=true,(x:any)=>x.functionVersion='$LATEST',(x:any)=>x.functionVersion+='\n',
  (x:any)=>x.cluster=x.cluster.replace('us-east-1','eu-west-1'),(x:any)=>x.campaigns.push(x.campaigns[0]),(x:any)=>x.campaigns=[],
  (x:any)=>x.campaigns[0].runtime.taskDefinition=x.campaigns[0].runtime.taskDefinition.replace(':1',':latest'),(x:any)=>x.campaigns[0].grantHash='latest']){
  const copy=structuredClone(s);modify(copy);assert.throws(()=>parseAdaptiveWatchdogScope(Buffer.from(JSON.stringify(copy)),pin(copy)));
 }
});
test('pre-grant empty inventory atomically advertises both indicators after full scan',async()=>{
 const f=await fixture(),r=await adaptiveWatchdogHostTick(f.ecs,f.db,f.processor,f.scope,pin(f.scope),1000,f.signal);
 assert.equal(r.inspected,0);assert.equal(r.reconciledUnlisted,0);assert.equal(r.sdkCalls,5);
 const writes=f.calls.filter(c=>c.constructor.name==='UpdateCommand');assert.equal(writes.length,1);
 assert.match(writes[0].input.UpdateExpression,/last_success = :now, adaptive_last_success = :now/);
 assert.equal(writes[0].input.ExpressionAttributeValues[':scope'],pin(f.scope));
 assert.equal(f.calls.at(-1),writes[0]);
});
test('unrecognized adaptive family with stripped tags withholds all health writes',async()=>{
 const f=await fixture(),arn=f.scope.cluster.replace(':cluster/',':task/')+'/'+'a'.repeat(32);
 f.ecs.send=async(c:any)=>{f.calls.push(c);return c.constructor.name==='ListTasksCommand'?{taskArns:[arn]}:
  {tasks:[{taskArn:arn,taskDefinitionArn:f.scope.campaigns[0].runtime.taskDefinition,tags:[]}]};};
 await assert.rejects(adaptiveWatchdogHostTick(f.ecs,f.db,f.processor,f.scope,pin(f.scope),1000,f.signal));
 assert.ok(!f.calls.some(c=>c.constructor.name==='UpdateCommand'));
});
test('present but invalid durable session cannot be treated as empty cluster health',async()=>{
 const f=await fixture();f.db.send=async(c:any)=>{f.calls.push(c);return c.constructor.name==='ScanCommand'?{Items:[]}:{Item:{version:'corrupt'}};};
 await assert.rejects(adaptiveWatchdogHostTick(f.ecs,f.db,f.processor,f.scope,pin(f.scope),1000,f.signal),/missing\/corrupt/);
 assert.ok(!f.calls.some(c=>c.constructor.name==='UpdateCommand'));
});
test('timeout and call cap apply even to legacy SDK sends with no explicit options',async()=>{
 const calls:any[]=[],source:any={send:async(c:any,o:any)=>{calls.push(o);return {};},config:{}},controller=new AbortController(),budget={remaining:1};
 const ecs=boundedWatchdogClient(source,'ecs',controller.signal,budget);
 await assert.rejects(ecs.send(new RunTaskCommand({taskDefinition:'forbidden'})),/boundary/);assert.equal(calls.length,0);
 await ecs.send(new ListTasksCommand({}));assert.equal(calls[0].abortSignal,controller.signal);
 await assert.rejects(ecs.send(new ListTasksCommand({})),/boundary/);controller.abort();
 await assert.rejects(ecs.send(new ListTasksCommand({})));assert.equal(calls.length,1);
});
test('AccessDenied stops sends across both shared clients without retry',async()=>{
 let calls=0;const budget={remaining:256},signal=new AbortController().signal;
 const source:any={config:{},send:async()=>{calls++;throw Object.assign(Error('denied'),{name:'AccessDeniedException'});}};
 const ecs=boundedWatchdogClient(source,'ecs',signal,budget),db=boundedWatchdogClient(source,'dynamodb',signal,budget);
 await assert.rejects(ecs.send(new ListTasksCommand({})),/denied/);
 await assert.rejects(db.send(new GetCommand({TableName:'test',Key:{}})),/boundary/);assert.equal(calls,1);
});
test('unbounded unique inventory pagination hits call limit without announcing health',async()=>{
 const f=await fixture();let count=0;f.ecs.send=async()=>({taskArns:[],nextToken:String(++count)});
 await assert.rejects(adaptiveWatchdogHostTick(f.ecs,f.db,f.processor,f.scope,pin(f.scope),1000,f.signal),/boundary/);
 assert.equal(count,255);assert.ok(!f.calls.some(c=>c.constructor.name==='UpdateCommand'));
});
test('watchdog credentials require independent exact Lambda role context',()=>{
 const env={AWS_REGION:'us-east-1',AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-watchdog',AWS_LAMBDA_FUNCTION_VERSION:'1',
  AWS_ACCESS_KEY_ID:'synthetic',AWS_SECRET_ACCESS_KEY:'synthetic',AWS_SESSION_TOKEN:'synthetic'};
 assert.equal(adaptiveWatchdogCredentials(env,'1').sessionToken,'synthetic');
 for(const mutation of [{AWS_PROFILE:'operator'},{AWS_SESSION_TOKEN:''},{AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-controller'},
  {AWS_REGION:'eu-west-1'},{AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/foreign'}])assert.throws(()=>adaptiveWatchdogCredentials({...env,...mutation},'1'));
});
