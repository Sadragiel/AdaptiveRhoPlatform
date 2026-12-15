import assert from 'node:assert/strict';
import test from 'node:test';
import {Readable} from 'node:stream';
import {AdaptiveVersionedObjects,adaptiveExactReadFailureKind} from '../lib/adaptive-versioned-objects.js';
const signal=new AbortController().signal,owner='000000000000',bucket=`adaptive-rho-dev-artifacts-${owner}-us-east-1`,key='adaptive/unit/configuration/a.json',bytes=Buffer.from('{"synthetic":true}');
function setup(){const rows=new Map<string,Buffer>(),calls:any[]=[];const effects={lost:false,deny:false,transientReads:0,metadata:{},region:'us-east-1',retries:1};
 const client:any={config:{region:async()=>effects.region,maxAttempts:async()=>effects.retries},send:async(c:any)=>{calls.push(c);if(effects.deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  if(c.constructor.name==='GetObjectCommand'&&effects.transientReads-->0)throw Object.assign(Error('reset'),{code:'ECONNRESET'});
  if(c.constructor.name==='PutObjectCommand'){assert.equal(c.input.IfNoneMatch,'*');if(rows.has(c.input.Key))throw Error('exists');rows.set(c.input.Key,Buffer.from(c.input.Body));
   if(effects.lost)throw Error('lost committed ACK');return{VersionId:'v1',ServerSideEncryption:'AES256',ChecksumSHA256:c.input.ChecksumSHA256};}
  const b=rows.get(c.input.Key);if(!b)throw Object.assign(Error('missing without ListBucket'),{name:'AccessDenied',$metadata:{httpStatusCode:403}});
  return{VersionId:'v1',ContentLength:b.length,ServerSideEncryption:'AES256',...(c.constructor.name==='GetObjectCommand'?{Body:Readable.from([b])}:{}),...effects.metadata};}};
 const objects=(limits:any={calls:40,bytes:10000,objectBytes:1000,writes:1})=>new AdaptiveVersionedObjects(client,owner,bucket,['adaptive/unit/'],limits);
 return{rows,calls,effects,objects};
}
test('conditional publication, exact version readback and replay never overwrite',async()=>{const f=setup(),o=f.objects();assert.equal(await o.putIfAbsent(key,bytes,signal),'v1');
 assert.deepEqual(f.calls.map(c=>c.constructor.name),['PutObjectCommand','GetObjectCommand']);
 assert.equal(f.calls[1].input.VersionId,'v1');
 assert.equal(await o.putIfAbsent(key,bytes,signal),'v1');assert.deepEqual(await o.read(key,'v1',signal),bytes);
 assert.equal(f.calls.filter(c=>c.constructor.name==='PutObjectCommand').length,1);assert.ok(f.calls.every(c=>c.input.ExpectedBucketOwner===owner));
 await assert.rejects(o.putIfAbsent(key,Buffer.from('other'),signal));});
test('lost committed PUT ACK reconciles with exact bytes and one PUT',async()=>{const f=setup();f.effects.lost=true;assert.equal(await f.objects().putIfAbsent(key,bytes,signal),'v1');assert.equal(f.calls.filter(c=>c.constructor.name==='PutObjectCommand').length,1);});
test('immutable collision can adopt only equal exact bytes with one attempted PUT',async()=>{
 const f=setup();f.rows.set(key,bytes);assert.equal(await f.objects().putIfAbsent(key,bytes,signal),'v1');
 assert.deepEqual(f.calls.map(c=>c.constructor.name),['PutObjectCommand','HeadObjectCommand','GetObjectCommand']);
 const g=setup();g.rows.set(key,Buffer.from('x'.repeat(bytes.length)));
 await assert.rejects(g.objects().putIfAbsent(key,bytes,signal),/immutable object bytes conflict/);
 assert.deepEqual(g.rows.get(key),Buffer.from('x'.repeat(bytes.length)));
});
test('AccessDenied poisons all later sends',async()=>{const f=setup(),o=f.objects();f.effects.deny=true;await assert.rejects(o.putIfAbsent(key,bytes,signal),{name:'AccessDeniedException'});
 f.effects.deny=false;await assert.rejects(o.putIfAbsent(key,bytes,signal));assert.equal(f.calls.length,1);});
test('exact-version read permits one transient retry and no more',async()=>{const f=setup();f.rows.set(key,bytes);f.effects.transientReads=1;
 assert.deepEqual(await f.objects().read(key,'v1',signal),bytes);assert.equal(f.calls.length,2);
 const g=setup();g.rows.set(key,bytes);g.effects.transientReads=2;await assert.rejects(g.objects().read(key,'v1',signal));assert.equal(g.calls.length,2);
});
test('exact-read classifier covers smithy retry traits and bounded network analogs without retrying auth or corruption',()=>{
 for(const error of [{$retryable:{throttling:true}},{$metadata:{httpStatusCode:429}},{code:'ERR_STREAM_PREMATURE_CLOSE'},{code:'EAI_AGAIN'},{code:'ENOTFOUND'},
  {code:'ERR_HTTP2_STREAM_ERROR',message:'NGHTTP2_REFUSED_STREAM'},{name:'SlowDown'}])
  assert.equal(adaptiveExactReadFailureKind(error),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind({name:'AccessDeniedException'}),'AUTH');
 assert.equal(adaptiveExactReadFailureKind({name:'UnknownError',$metadata:{httpStatusCode:403}}),'AUTH');
 assert.equal(adaptiveExactReadFailureKind({name:'NoSuchVersion',$metadata:{httpStatusCode:404}}),'METADATA');
 assert.equal(adaptiveExactReadFailureKind({code:'ERR_HTTP2_STREAM_ERROR',message:'certificate failure'}),'OTHER');
 assert.equal(adaptiveExactReadFailureKind(Error('object stream truncated')),'METADATA');
 assert.equal(adaptiveExactReadFailureKind(Error('foreign deterministic failure')),'OTHER');
});
test('exact-read classifier inspects a bounded cause chain with fail-closed precedence',()=>{
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{cause:Object.assign(Error('dns'),{code:'ENOTFOUND'})})),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{originalError:Object.assign(Error('stream'),{code:'ERR_HTTP2_STREAM_ERROR',message:'NGHTTP2_REFUSED_STREAM'})})),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{cause:Object.assign(Error('denied'),{name:'AccessDeniedException',cause:Object.assign(Error('dns'),{code:'ENOTFOUND'})})})),'AUTH');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{cause:Object.assign(Error('missing'),{name:'NoSuchVersion',cause:Object.assign(Error('dns'),{code:'ENOTFOUND'})})})),'METADATA');
 const cycle:any=Error('cycle');cycle.cause=cycle;assert.equal(adaptiveExactReadFailureKind(cycle),'OTHER');
 let deep:any=Object.assign(Error('dns'),{code:'ENOTFOUND'});for(let i=0;i<5;i++)deep=Object.assign(Error('wrapper'),{cause:deep});
 assert.equal(adaptiveExactReadFailureKind(deep),'OTHER');
});
test('exact-read classifier covers bounded Node 22 AggregateError transport shapes',()=>{
 const aggregate=Object.assign(new AggregateError([
  Object.assign(Error('connect ETIMEDOUT 2600:1f18::1:443'),{code:'ETIMEDOUT'}),
  Object.assign(Error('connect ENETUNREACH 2600:1f18::2:443'),{code:'ENETUNREACH'}),
 ],'connect failed'),{code:'ERR_SOCKET_CONNECTION_TIMEOUT'});
 assert.equal(adaptiveExactReadFailureKind(aggregate),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{errors:[Error('socket hang up')]})),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{errors:[Object.assign(Error('checksum mismatch'),{name:'ChecksumMismatch'})]})),'TRANSIENT');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{errors:[Object.assign(Error('dns'),{code:'ENOTFOUND'}),Object.assign(Error('denied'),{name:'AccessDeniedException'})]})),'AUTH');
 assert.equal(adaptiveExactReadFailureKind(Object.assign(Error('wrapper'),{errors:[Object.assign(Error('dns'),{code:'ENOTFOUND'}),Object.assign(Error('missing'),{name:'NoSuchVersion'})]})),'METADATA');
 const tooWide=Object.assign(Error('wrapper'),{errors:[Error('x'),Error('x'),Error('x'),Error('x'),Object.assign(Error('dns'),{code:'ENOTFOUND'})]});
 assert.equal(adaptiveExactReadFailureKind(tooWide),'OTHER');
});
test('retry count remains capped at the approved initial call plus one retry',()=>{
 const f=setup();assert.doesNotThrow(()=>f.objects({calls:2,bytes:100,objectBytes:100,writes:0,readAttempts:2,retryDelayMilliseconds:100}));
 assert.throws(()=>f.objects({calls:3,bytes:100,objectBytes:100,writes:0,readAttempts:3,retryDelayMilliseconds:100}),/unbounded/);
 assert.throws(()=>f.objects({calls:2,bytes:100,objectBytes:100,writes:0,readAttempts:2,retryDelayMilliseconds:251}),/unbounded/);
});
for(const[name,metadata]of Object.entries({version:{VersionId:'other'},encryption:{ServerSideEncryption:'aws:kms'},truncated:{ContentLength:100},oversized:{ContentLength:1001},deleted:{DeleteMarker:true}}))
 test('rejects '+name+' without retry',async()=>{const f=setup();f.rows.set(key,bytes);f.effects.metadata=metadata;await assert.rejects(f.objects().read(key,'v1',signal));assert.equal(f.calls.length,1);});
test('call/byte/write limits, wrong region/retries, path traversal and mutable reads rejected',async()=>{
 const f=setup();f.rows.set(key,bytes);await assert.rejects(f.objects({calls:1,bytes:1,objectBytes:100,writes:0}).read(key,'v1',signal));
 await assert.rejects(f.objects({calls:1,bytes:100,objectBytes:100,writes:0}).putIfAbsent(key,bytes,signal));
 const o=f.objects();for(const bad of ['adaptive/other/a.json','adaptive/unit/../bad.json','https://example.com'])await assert.rejects(o.read(bad,'v1',signal));
 await assert.rejects(o.read(key,'null',signal));f.effects.retries=2;await assert.rejects(o.read(key,'v1',signal));f.effects.retries=1;f.effects.region='eu-central-1';await assert.rejects(o.read(key,'v1',signal));
});
