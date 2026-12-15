import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import type {S3Client} from '@aws-sdk/client-s3';
import {AdaptiveWorkerArtifacts,adaptiveWorkerS3} from '../lib/adaptive-worker-artifacts.js';
import {fixture} from './fixtures/adaptive-result.js';
const signal=()=>new AbortController().signal;
async function setup(change?:(response:any,command:any)=>any){
 const f=await fixture(),calls:any[]=[];let stored:Buffer;let stream:Readable|undefined;
 const s3={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,options:any)=>{
  assert.ok(options.abortSignal);options.abortSignal.throwIfAborted();calls.push(c);const i=c.input;
  let r:any;if(c.constructor.name==='PutObjectCommand'){
   stored=Buffer.from(i.Body);r={VersionId:'result-version',ChecksumSHA256:i.ChecksumSHA256,ServerSideEncryption:'AES256'};
  }else{const b=i.Key===f.d.input.key?f.input:stored;stream=Readable.from([b]);r={VersionId:i.VersionId,ContentLength:b.length,Body:stream};}
  return change?change(r,c):r;
 }};
 return {f,calls,s3,stream:()=>stream,objects:new AdaptiveWorkerArtifacts(s3 as unknown as S3Client,JSON.stringify(f.d))};
}
test('reads exact input version/hash and conditionally publishes/read-verifies exact result version',async()=>{
 const {f,calls,objects}=await setup();assert.deepEqual(await objects.input(signal()),f.input);
 const ref=await objects.result(Buffer.from(JSON.stringify(f.r)),signal());assert.equal(ref.version,'result-version');assert.equal(calls.length,3);
 assert.equal(calls[0].input.VersionId,'v1');assert.equal(calls[1].input.IfNoneMatch,'*');assert.equal(calls[1].input.ServerSideEncryption,'AES256');
 assert.equal(calls[2].input.VersionId,'result-version');assert.equal(calls[2].input.Key,ref.key);
 for(const c of calls){assert.equal(c.input.ExpectedBucketOwner,'0'.repeat(12));assert.equal(c.input.Bucket,f.d.runtime.bucket);}
 await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()),/single-attempt/);assert.equal(calls.length,3);
});
for(const field of ['VersionId','ContentLength','Body','DeleteMarker'])test('input rejects bad metadata '+field,async()=>{
 const {objects,stream}=await setup(r=>({...r,[field]:field==='DeleteMarker'?true:undefined}));await assert.rejects(()=>objects.input(signal()));
 // Missing Body cannot be destroyed by the adapter; other returned streams can.
 if(field!=='Body')assert.equal(stream()!.destroyed,true);
});
for(const mode of ['hash','truncated','overflow'])test('input fails closed on '+mode,async()=>{
 const {objects}=await setup(r=>{const length=r.ContentLength;r.Body=Readable.from([Buffer.alloc(mode==='overflow'?length+1:mode==='truncated'?length-1:length)]);return r;});
 await assert.rejects(()=>objects.input(signal()));
});
for(const field of ['VersionId','ChecksumSHA256','ServerSideEncryption'])test('PUT metadata '+field+' cannot count as verified publication',async()=>{
 const {objects,calls}=await setup((r,c)=>c.constructor.name==='PutObjectCommand'?{...r,[field]:field==='VersionId'?'null':'wrong'}:r);
 await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()));assert.equal(calls.length,1);
 await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()));assert.equal(calls.length,1);
});
for(const name of ['AccessDenied','TimeoutError','PreconditionFailed','ConditionalRequestConflict'])test('PUT '+name+' never retries or overwrites',async()=>{
 const {objects,calls}=await setup(()=>{throw Object.assign(Error('sdk failure'),{name});});
 await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()),{name});await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()));assert.equal(calls.length,1);
});
test('region/retries/cancel/size guards precede writes',async()=>{
 const {objects,s3,calls}=await setup();s3.config.maxAttempts=async()=>2;await assert.rejects(()=>objects.input(signal()));
 s3.config.maxAttempts=async()=>1;s3.config.region=async()=>'us-west-2';await assert.rejects(()=>objects.result(Buffer.from('{}'),signal()));
 s3.config.region=async()=>'us-east-1';await assert.rejects(()=>objects.result(Buffer.alloc(5*1024*1024+1),signal()));
 const c=new AbortController();c.abort();await assert.rejects(()=>objects.input(c.signal));assert.equal(calls.length,0);
});
test('production S3 factory pins endpoint and disables retries',async()=>{
 const c=adaptiveWorkerS3(async()=>({accessKeyId:'LOCAL',secretAccessKey:'LOCAL'}));
 try{assert.equal(await c.config.region(),'us-east-1');assert.equal(await c.config.maxAttempts(),1);assert.equal((await c.config.endpoint!()).hostname,'s3.us-east-1.amazonaws.com');
  assert.equal(c.config.followRegionRedirects,false);}finally{c.destroy();}
});
