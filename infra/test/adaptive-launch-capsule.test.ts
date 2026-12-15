import test from 'node:test';
import assert from 'node:assert/strict';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {encode,hash,digest,signal} from './fixtures/adaptive-admission.js';
import {boundAdaptiveLaunch} from '../lib/adaptive-launch-coordinator.js';
import {adaptiveLaunchDeploymentCapsule,bindAdaptiveLaunchCapsule,adaptiveLaunchSelf} from '../lib/adaptive-launch-capsule.js';
const fixture=launchFixture();
async function setup(){
 const f=await fixture,{invokerArn,...e}=structuredClone(f.envelope),financialEvidence=encode({synthetic:true}),
  review=encode({testOnly:true}); // NOT financial authorization; verifier is tested separately.
 e.financial.evidenceHash=digest(financialEvidence);e.financial.serviceBoundsHash=digest(review);
 const capsule=adaptiveLaunchDeploymentCapsule(e,financialEvidence,review),context={invokedFunctionArn:invokerArn,functionVersion:invokerArn.split(':').at(-1)!};
 return{f,e,capsule,context};
}
test('launch v2 capsule is finite and hash pinned without knowing own future version',async()=>{
 const t=await setup(),bound=bindAdaptiveLaunchCapsule(encode(t.capsule),t.context);
 assert.equal(JSON.parse(t.capsule.envelope).invokerArn,adaptiveLaunchSelf);
 assert.equal(JSON.parse(t.capsule.serviceReview).invokerArn,adaptiveLaunchSelf);
 assert.equal(bound.envelope.invokerArn,t.context.invokedFunctionArn);
 assert.equal(bound.sourceCapsuleHash,hash(t.capsule));
 assert.equal(bound.envelope.financial.serviceBoundsHash,digest(bound.serviceReview));
 assert.deepEqual(bound.envelope.profile,t.e.profile);
 assert.deepEqual(bound.envelope.budget,t.e.budget);
 const other=bindAdaptiveLaunchCapsule(encode(t.capsule),{functionVersion:'17',invokedFunctionArn:t.context.invokedFunctionArn.replace(/:[0-9]+$/,':17')});
 assert.notEqual(other.envelope.financial.serviceBoundsHash,bound.envelope.financial.serviceBoundsHash);
 assert.equal(other.sourceCapsuleHash,bound.sourceCapsuleHash);
});
test('concrete v1 capsule remains supported but cannot change version',async()=>{
 const t=await setup(),b=bindAdaptiveLaunchCapsule(encode(t.capsule),t.context),c={schemaVersion:'14B.adaptive-launch-capsule.1',envelope:b.envelopeRaw,financialEvidence:b.financialEvidence,serviceReview:b.serviceReview};
 assert.deepEqual(bindAdaptiveLaunchCapsule(encode(c),t.context).envelope,b.envelope);
 assert.throws(()=>bindAdaptiveLaunchCapsule(encode(c),{functionVersion:'17',invokedFunctionArn:t.context.invokedFunctionArn.replace(/:[0-9]+$/,':17')}));
});
for(const kind of ['unqualified','alias','mismatch','account','financial','review','slots','extra','whitespace','nested-slot'])test('launch self-binding refuses '+kind,async()=>{
 const t=await setup(),c=structuredClone(t.capsule),ctx={...t.context},e=JSON.parse(c.envelope),r=JSON.parse(c.serviceReview);
 if(kind==='unqualified')ctx.invokedFunctionArn=ctx.invokedFunctionArn.replace(/:[0-9]+$/,'');
 if(kind==='alias'){ctx.functionVersion='worker-ingress';ctx.invokedFunctionArn=ctx.invokedFunctionArn.replace(/:[0-9]+$/,':worker-ingress');}
 if(kind==='mismatch')ctx.functionVersion='17';
 if(kind==='account')ctx.invokedFunctionArn=ctx.invokedFunctionArn.replace('000000000000','111111111111');
 if(kind==='financial')c.financialEvidence=encode({tampered:true});
 if(kind==='review')c.serviceReview=encode({...r,tampered:true});
 if(kind==='slots'){e.invokerArn=t.context.invokedFunctionArn;c.envelope=encode(e);}
 if(kind==='extra')(c as any).authorization=true;
 if(kind==='whitespace'){c.envelope=JSON.stringify(e,null,2);}
 if(kind==='nested-slot'){e.completionFunctionArn=adaptiveLaunchSelf;c.envelope=encode(e);}
 assert.throws(()=>bindAdaptiveLaunchCapsule(encode(c),ctx));
});
test('capsule builder refuses guessed own ARN and unpinned evidence',async()=>{
 const t=await setup();assert.throws(()=>adaptiveLaunchDeploymentCapsule({...t.e,invokerArn:t.context.invokedFunctionArn} as any,t.capsule.financialEvidence,'{}'));
 assert.throws(()=>adaptiveLaunchDeploymentCapsule(t.e,'tampered','{}'));
});
test('late-bound launch still uses actual coordinator, one admission/start and replay fence',async()=>{
 const f=await launchFixture(),{invokerArn,...e}=structuredClone(f.envelope),review=encode({local:true}),financial=encode({local:true});
 e.financial.evidenceHash=digest(financial);e.financial.serviceBoundsHash=digest(review);
 const capsule=adaptiveLaunchDeploymentCapsule(e,financial,review),c=bindAdaptiveLaunchCapsule(encode(capsule),f.context);
 const handler=boundAdaptiveLaunch(c.envelopeRaw,digest(c.envelopeRaw),f.ports,()=>f.f.effects.now);
 await handler(f.event,f.context,signal);
 await assert.rejects(handler(f.event,f.context,signal));
 assert.equal(f.counts.evidence,2);
});
