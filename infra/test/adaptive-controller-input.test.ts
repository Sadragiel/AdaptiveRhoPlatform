import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {AdaptiveControllerInputs} from '../lib/adaptive-controller-input.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
async function setup(){
 const f=await controllerFixture(),calls:any[]=[];let stored:Buffer|undefined,lost=false,denied=false,corrupt=false;
 const s3:any={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{
  calls.push(c);if(denied)throw Object.assign(Error('denied'),{name:'AccessDenied'});
  if(c.constructor.name==='HeadObjectCommand'){if(!stored)throw Object.assign(Error('absent without ListBucket'),{name:'AccessDenied',$metadata:{httpStatusCode:403}});return {VersionId:'v1',ContentLength:stored.length,ServerSideEncryption:'AES256'};}
  if(c.constructor.name==='GetObjectCommand')return {VersionId:'v1',ContentLength:stored!.length,ServerSideEncryption:'AES256',Body:Readable.from([corrupt?Buffer.alloc(stored!.length):stored!])};
  assert.equal(c.constructor.name,'PutObjectCommand');assert.equal(c.input.IfNoneMatch,'*');assert.equal(stored,undefined);stored=Buffer.from(c.input.Body);
  if(lost)throw Error('lost committed ACK');return {VersionId:'v1',ServerSideEncryption:'AES256',ChecksumSHA256:c.input.ChecksumSHA256};}};
 return {...f,calls,inputs:new AdaptiveControllerInputs(s3,f.scope,f.f.input),lose:()=>lost=true,deny:()=>denied=true,corrupt:()=>corrupt=true};
}
const signal=new AbortController().signal;
test('publish conditional once, full version read-back and cold repeat has no second PUT',async()=>{
 const x=await setup(),a=await x.inputs.forPlan(x.plan,signal),b=await x.inputs.forPlan(x.plan,signal);assert.deepEqual(a,b);
 assert.equal(x.calls[0].constructor.name,'PutObjectCommand');
 assert.equal(x.calls.filter(c=>c.constructor.name==='PutObjectCommand').length,1);
 assert.ok(x.calls.every(c=>c.input.ExpectedBucketOwner==='0'.repeat(12)));
});
test('lost committed input ACK is reconciled with reads, not another write',async()=>{
 const x=await setup();x.lose();assert.equal((await x.inputs.forPlan(x.plan,signal)).version,'v1');assert.equal(x.calls.filter(c=>c.constructor.name==='PutObjectCommand').length,1);
});
test('AccessDenied stops immediately and is not treated as missing input',async()=>{
 const x=await setup();x.deny();await assert.rejects(x.inputs.forPlan(x.plan,signal),{name:'AccessDenied'});assert.equal(x.calls.length,1);
});
test('existing corrupt input is refused, never overwritten',async()=>{
 const x=await setup();await x.inputs.forPlan(x.plan,signal);x.corrupt();await assert.rejects(x.inputs.forPlan(x.plan,signal),/bytes conflict/);
 assert.equal(x.calls.filter(c=>c.constructor.name==='PutObjectCommand').length,1);
});
