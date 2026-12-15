import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {GetCommand,DeleteCommand} from '@aws-sdk/lib-dynamodb';
import {StartExecutionCommand,StopExecutionCommand} from '@aws-sdk/client-sfn';
import {AdaptiveLaunchStageError,adaptiveLaunchFailureMarker,classifiedAdaptiveLaunchFailure,parseAdaptiveLaunchReference,encodeAdaptiveLaunchInlineCapsule,parseAdaptiveLaunchInlineCapsule,adaptiveLaunchCredentials,boundedAdaptiveLaunchClient,adaptiveLaunchObjectLimits,adaptiveLaunchTransportTimeouts} from '../lib/adaptive-launch-host.js';
import {AdaptiveVersionedObjects} from '../lib/adaptive-versioned-objects.js';
const pin='sha256:'+'a'.repeat(64),ref={key:'adaptive-launch/v2-local/'+'a'.repeat(64)+'.json',version:'local-v1',sha256:pin,bytes:123},
 arn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-launch:1',
 env={AWS_REGION:'us-east-1',AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-launch',AWS_LAMBDA_FUNCTION_VERSION:'1',AWS_ACCESS_KEY_ID:'LOCAL',AWS_SECRET_ACCESS_KEY:'LOCAL',AWS_SESSION_TOKEN:'LOCAL'};
test('launch diagnostic marker exposes only an enumerated non-secret phase',()=>{
 assert.equal(adaptiveLaunchFailureMarker(new AdaptiveLaunchStageError('LAUNCH_ADMISSION_AUTH')),'ADAPTIVE_HOST_FAILED:LAUNCH_ADMISSION_AUTH');
 assert.equal(adaptiveLaunchFailureMarker(new AdaptiveLaunchStageError('LAUNCH_CAPSULE_TRANSPORT')),'ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT');
 assert.equal(adaptiveLaunchFailureMarker(Error('SECRET_ACCESS_KEY=must-not-leak')),'ADAPTIVE_HOST_FAILED');
 assert.equal(classifiedAdaptiveLaunchFailure('LAUNCH_REGISTRY',Error('SECRET')).code,'LAUNCH_REGISTRY');
 assert.equal(classifiedAdaptiveLaunchFailure('LAUNCH_ADMISSION',Object.assign(Error('SECRET'),{name:'AccessDeniedException'})).code,'LAUNCH_ADMISSION_AUTH');
 assert.equal(classifiedAdaptiveLaunchFailure('LAUNCH_ADMISSION',Object.assign(Error('SECRET'),{name:'TransactionCanceledException'})).code,'LAUNCH_ADMISSION_CONDITION');
 assert.equal(classifiedAdaptiveLaunchFailure('LAUNCH_ADMISSION',Error('SECRET')).code,'LAUNCH_ADMISSION_OTHER');
 const classified=new AdaptiveLaunchStageError('LAUNCH_EVIDENCE');assert.equal(classifiedAdaptiveLaunchFailure('LAUNCH_PARENT',classified),classified);
});
test('launch config reference must be immutable, bounded and content-addressed',()=>{
 assert.deepEqual(parseAdaptiveLaunchReference(JSON.stringify(ref)),ref);
 for(const r of [{...ref,key:'other/x'},{...ref,key:ref.key+'\n'},{...ref,version:'null'},{...ref,bytes:200001},{...ref,sha256:pin+'\n'},{...ref,extra:1}])assert.throws(()=>parseAdaptiveLaunchReference(JSON.stringify(r)));
});
test('inline launch capsule is deterministic, bounded and content-addressed',()=>{
 const capsule=JSON.stringify({schemaVersion:'14B.synthetic-capsule.1',payload:'x'.repeat(8000)}),hash='sha256:'+createHash('sha256').update(capsule).digest('hex'),reference=JSON.stringify({...ref,sha256:hash,bytes:Buffer.byteLength(capsule),key:`adaptive-launch/v2-local/${hash.slice(7)}.json`}),encoded=encodeAdaptiveLaunchInlineCapsule(reference,capsule);
 assert(Buffer.byteLength(encoded)+Buffer.byteLength('ADAPTIVE_RHO_LAUNCH_CAPSULE')<=4000);
 assert.equal(parseAdaptiveLaunchInlineCapsule(encoded).toString(),capsule);
 const changed=JSON.parse(encoded);changed.h='sha256:'+'0'.repeat(64);assert.throws(()=>parseAdaptiveLaunchInlineCapsule(JSON.stringify(changed)));
 changed.h=hash;changed.b=changed.b.slice(0,-1)+'A';assert.throws(()=>parseAdaptiveLaunchInlineCapsule(JSON.stringify(changed)));
 assert.throws(()=>encodeAdaptiveLaunchInlineCapsule(reference,capsule+'x'));
});
test('launch credentials isolated and bound to exact Lambda version/account',()=>{
 assert.equal(adaptiveLaunchCredentials(env,arn,'1').account,'000000000000');
 for(const change of [{AWS_PROFILE:'operator'},{AWS_REGION:'us-west-2'},{AWS_LAMBDA_FUNCTION_VERSION:'2'},{AWS_SESSION_TOKEN:''}])assert.throws(()=>adaptiveLaunchCredentials({...env,...change},arn,'1'));
 assert.throws(()=>adaptiveLaunchCredentials(env,arn+'\n','1'));assert.throws(()=>adaptiveLaunchCredentials(env,arn,'$LATEST'));
});
test('shared SDK ceiling, cancellation, allowed commands and AccessDenied poison',async()=>{
 const signal=new AbortController().signal,budget={remaining:2,denied:false},calls:any[]=[],raw={config:{},send:async(c:any)=>{calls.push(c);return{};}},db=boundedAdaptiveLaunchClient(raw,'db',signal,budget),sfn=boundedAdaptiveLaunchClient(raw,'sfn',signal,budget);
 await assert.rejects(()=>db.send(new DeleteCommand({TableName:'local',Key:{pk:'x'}})));assert.equal(calls.length,0);
 await db.send(new GetCommand({TableName:'local',Key:{pk:'x'}}));await sfn.send(new StartExecutionCommand({stateMachineArn:arn}));
 await assert.rejects(()=>db.send(new GetCommand({TableName:'local',Key:{pk:'x'}})));assert.equal(calls.length,2);
 await assert.rejects(()=>sfn.send(new StopExecutionCommand({executionArn:arn})));
 const denied={remaining:5,denied:false},throwing={config:{},send:async(_c:any)=>{throw Object.assign(Error('denied'),{name:'AccessDeniedException'});}},d=boundedAdaptiveLaunchClient(throwing,'db',signal,denied);
 await assert.rejects(()=>d.send(new GetCommand({TableName:'local',Key:{pk:'x'}})),{name:'AccessDeniedException'});assert.equal(denied.remaining,0);assert.equal(denied.denied,true);
});
test('installed launch object budget is accepted by the bounded transport',()=>{
 const owner='000000000000',client:any={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async()=>({})};
 assert.doesNotThrow(()=>new AdaptiveVersionedObjects(client,owner,`adaptive-rho-dev-artifacts-${owner}-us-east-1`,
  ['jobs/v2/generation/example/configuration/','adaptive/example/configuration/'],adaptiveLaunchObjectLimits));
 assert.equal(adaptiveLaunchObjectLimits.bytes,64*1048576);
 assert.equal(adaptiveLaunchObjectLimits.readAttempts,2);assert.equal(adaptiveLaunchObjectLimits.retryDelayMilliseconds,100);
});
test('cold exact-version reads get bounded TLS headroom without relaxing mutations',()=>{
 assert.deepEqual(adaptiveLaunchTransportTimeouts.mutation,{connectionTimeout:1000,requestTimeout:3000});
 assert.deepEqual(adaptiveLaunchTransportTimeouts.exactVersionRead,{connectionTimeout:3000,requestTimeout:15000});
 assert(adaptiveLaunchTransportTimeouts.exactVersionRead.connectionTimeout>adaptiveLaunchTransportTimeouts.mutation.connectionTimeout);
 assert(adaptiveLaunchTransportTimeouts.exactVersionRead.requestTimeout>adaptiveLaunchTransportTimeouts.mutation.requestTimeout);
});
