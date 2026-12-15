import assert from 'node:assert/strict';
import test from 'node:test';
import {authenticateAdaptiveWorker} from '../lib/adaptive-worker-auth.js';
import {fixture,hash} from './fixtures/adaptive-result.js';

import {authFixture} from './fixtures/adaptive-auth.js';
test('task identity derives from platform IAM session, not request payload',async()=>{
 const x=await authFixture(),v=authenticateAdaptiveWorker(x.event,x.context,x.config,1000001);assert.equal(v.taskId,x.f.expectation.taskId);
});
for(const [label,change]of Object.entries<(x:any)=>void>({noIAM:x=>delete x.event.requestContext.authorizer,
 headerOnly:x=>{delete x.event.requestContext.authorizer;x.event.headers={'x-user-arn':x.f.expectation.taskId};},
 role:x=>x.event.requestContext.authorizer.iam.userArn=x.event.requestContext.authorizer.iam.userArn.replace('adaptive-worker','operator'),
 roleID:x=>x.config.roleId='AROA'+'B'.repeat(17),foreignAccount:x=>x.event.requestContext.authorizer.iam.accountId='9'.repeat(12),
 mismatchedSession:x=>x.event.requestContext.authorizer.iam.userId+='x',domain:x=>x.event.requestContext.domainName='foreign',
 version:x=>x.context.functionVersion='2',direct:x=>x.context.invokedFunctionArn=x.config.functionAliasArn.replace(':worker-ingress',':1'),
 stale:x=>x.event.requestContext.timeEpoch=1,future:x=>x.event.requestContext.timeEpoch=1003000,query:x=>x.event.rawQueryString='task=foreign',
 bodyARN:x=>{x.event.body=JSON.stringify({...JSON.parse(x.event.body),taskId:x.f.expectation.taskId});},
 duplicate:x=>x.event.body=x.event.body.replace('"operation":"bootstrap"','"operation":"guard","operation":"bootstrap"'),
 oversized:x=>x.event.body='x'.repeat(12289),encoded:x=>x.event.isBase64Encoded=true})){
 test('IAM boundary rejects '+label,async()=>{const x=await authFixture();change(x);assert.throws(()=>authenticateAdaptiveWorker(x.event,x.context,x.config,1000001));});
}
