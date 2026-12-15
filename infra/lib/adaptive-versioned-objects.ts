import {GetObjectCommand,HeadObjectCommand,PutObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import {contentHash} from './cloud-worker-contract.js';
import {setTimeout as delay} from 'node:timers/promises';

const version=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1024&&v!=='null'&&!/[\x00-\x1f\x7f]/.test(v);
export type AdaptiveExactReadFailureKind='AUTH'|'TRANSIENT'|'METADATA'|'OTHER';
export function adaptiveExactReadFailureKind(error:any):AdaptiveExactReadFailureKind{
 // Node 22 connection setup may surface an AggregateError whose individual
 // socket/DNS failures live in `errors[]`, not in Smithy's cause/originalError
 // chain. Walk both shapes with strict depth/node/fan-out bounds. We inspect
 // only allowlisted fields and never serialize or expose an exception.
 const seen=new Set<unknown>(),chain:any[]=[],queue:[unknown,number][]=[[error,0]];
 while(queue.length&&chain.length<16){const[current,depth]=queue.shift()!;
  if(!current||typeof current!=='object'||seen.has(current)||depth>=5)continue;
  seen.add(current);chain.push(current);const row=current as any;
  for(const nested of [row.cause,row.originalError])if(nested&&typeof nested==='object')queue.push([nested,depth+1]);
  if(Array.isArray(row.errors))for(const nested of row.errors.slice(0,4))if(nested&&typeof nested==='object')queue.push([nested,depth+1]);
 }
 for(const item of chain){const status=Number(item?.$metadata?.httpStatusCode),name=String(item?.name??''),code=String(item?.code??''),message=String(item?.message??'');
  if([401,403].includes(status)||/AccessDenied|Unauthorized|InvalidAccessKey|SignatureDoesNotMatch|ExpiredToken|InvalidToken|UnrecognizedClient/.test(name)||
   /AccessDenied|Unauthorized|InvalidAccessKey|SignatureDoesNotMatch|ExpiredToken|InvalidToken|UnrecognizedClient/.test(code)||
   /\b(?:401|403)\b|Access ?Denied|SignatureDoesNotMatch|ExpiredToken/.test(message))return'AUTH';}
 for(const item of chain){const status=Number(item?.$metadata?.httpStatusCode),name=String(item?.name??''),code=String(item?.code??''),message=String(item?.message??'');
  if(status===404||['NoSuchKey','NoSuchVersion','NotFound'].includes(name)||
   ['NoSuchKey','NoSuchVersion','NotFound'].includes(code)||/NoSuchKey|NoSuchVersion|\b404\b/.test(message)||
   ['object metadata/version mismatch','adaptive object bytes exhausted','object stream truncated'].includes(message))return'METADATA';}
 for(const item of chain){const status=Number(item?.$metadata?.httpStatusCode),name=String(item?.name??''),code=String(item?.code??'');
  const message=String(item?.message??'');
  if(item?.$retryable===true||(item?.$retryable&&typeof item.$retryable==='object')||[408,429,500,502,503,504].includes(status)||
   ['AbortError','RequestAbortedError','TimeoutError','NetworkingError','RequestTimeout','RequestTimeoutException','SlowDown','ServiceUnavailable','InternalError','InternalServerError','ChecksumMismatch'].includes(name)||
   ['ECONNRESET','ECONNABORTED','ECONNREFUSED','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTFOUND','ENETDOWN','ENETUNREACH','EHOSTDOWN','EHOSTUNREACH',
    'ERR_STREAM_PREMATURE_CLOSE','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET'].includes(code)||
   (code==='ERR_HTTP2_STREAM_ERROR'&&message.includes('NGHTTP2_REFUSED_STREAM'))||
   /\b(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|ENETDOWN|ENETUNREACH|EHOSTDOWN|EHOSTUNREACH)\b|socket hang up|network socket disconnected|premature close|checksum mismatch/i.test(message))return'TRANSIENT';}
 return'OTHER';
}
/** Fixed-owner, bounded versioned JSON transport. No ambient clients, bucket
 * discovery, URI fetch, delete, list, multipart, overwrite or SDK write retry.
 * Only exact matching bytes can reconcile a lost conditional-PUT response. */
export class AdaptiveVersionedObjects {
 private calls=0;private bytes=0;private writes=0;private denied=false;
 private readonly attemptedPublications=new Set<string>();
 constructor(private readonly s3:S3Client,private readonly owner:string,private readonly bucket:string,private readonly prefixes:readonly string[],
  private readonly limits:{calls:number;bytes:number;objectBytes:number;writes:number;readAttempts?:number;retryDelayMilliseconds?:number}){
  this.prefixes=[...prefixes];this.limits={readAttempts:2,retryDelayMilliseconds:0,...limits};
  if(!/^[0-9]{12}$/.test(owner)||owner.length!==12||bucket!==`adaptive-rho-dev-artifacts-${owner}-us-east-1`||prefixes.length<1||prefixes.length>8||
   prefixes.some(p=>typeof p!=='string'||!p.endsWith('/')||!/^[A-Za-z0-9_./-]+\/$/.test(p)||p.slice(0,-1).split('/').some(s=>!s||s==='.'||s==='..'))||
   !Number.isSafeInteger(limits.calls)||limits.calls<1||limits.calls>1024||!Number.isSafeInteger(limits.bytes)||limits.bytes<1||limits.bytes>64*1048576||
   !Number.isSafeInteger(limits.objectBytes)||limits.objectBytes<1||limits.objectBytes>20*1048576||!Number.isSafeInteger(limits.writes)||limits.writes<0||limits.writes>16||
   !Number.isSafeInteger(this.limits.readAttempts)||this.limits.readAttempts!<1||this.limits.readAttempts!>2||
   !Number.isSafeInteger(this.limits.retryDelayMilliseconds)||this.limits.retryDelayMilliseconds!<0||this.limits.retryDelayMilliseconds!>250)
   throw Error('unbounded adaptive object transport');
 }
 private key(key:string){if(typeof key!=='string'||key.length>1024||!this.prefixes.some(p=>key.startsWith(p))||
  !/^[A-Za-z0-9_./-]+$/.test(key)||key.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('object outside installed scope');}
 private async send(command:any,signal:AbortSignal):Promise<any>{signal.throwIfAborted();if(this.denied||++this.calls>this.limits.calls)throw Error('adaptive object call budget exhausted');
  if(await this.s3.config.region()!=='us-east-1'||await this.s3.config.maxAttempts()!==1)throw Error('adaptive object client unbounded');
  signal.throwIfAborted();try{return await this.s3.send(command,{abortSignal:signal});}catch(e){if(adaptiveExactReadFailureKind(e)==='AUTH')this.denied=true;throw e;}}
 private async readOnce(key:string,versionId:string,signal:AbortSignal):Promise<Buffer>{
  const r=await this.send(new GetObjectCommand({Bucket:this.bucket,Key:key,VersionId:versionId,ExpectedBucketOwner:this.owner}),signal),
   stream=r.Body as (AsyncIterable<Uint8Array>&{destroy?:()=>void})|undefined;
  try{
   if(r.VersionId!==versionId||r.DeleteMarker||r.ServerSideEncryption!=='AES256'||!Number.isSafeInteger(r.ContentLength)||r.ContentLength<0||
    r.ContentLength>this.limits.objectBytes||!stream)throw Error('object metadata/version mismatch');
   const chunks:Uint8Array[]=[];let count=0;
   for await(const chunk of stream){signal.throwIfAborted();if(!(chunk instanceof Uint8Array)||(count+=chunk.length)>r.ContentLength||
    (this.bytes+=chunk.length)>this.limits.bytes)throw Error('adaptive object bytes exhausted');chunks.push(chunk);}
   signal.throwIfAborted();if(count!==r.ContentLength)throw Error('object stream truncated');return Buffer.concat(chunks);
  }finally{stream?.destroy?.();}
 }
 async read(key:string,versionId:string,signal:AbortSignal):Promise<Buffer>{this.key(key);if(!version(versionId))throw Error('exact object version required');
  for(let attempt=1;;attempt++)try{return await this.readOnce(key,versionId,signal);}catch(error){
   signal.throwIfAborted();if(adaptiveExactReadFailureKind(error)!=='TRANSIENT'||attempt>=this.limits.readAttempts!)throw error;
   // Retries are opt-in, bounded to exact-version idempotent reads and remain
   // inside the existing call/byte ceilings. SDK maxAttempts stays one, so no
   // Head/Put or mutation obtains an implicit retry.
   if(this.limits.retryDelayMilliseconds)await delay(this.limits.retryDelayMilliseconds,undefined,{signal});
  }
 }
 async putIfAbsent(key:string,input:Uint8Array,signal:AbortSignal):Promise<string>{this.key(key);const bytes=Buffer.from(input);
  if(bytes.length<1||bytes.length>this.limits.objectBytes||this.limits.writes===0)throw Error('object publication outside bound');
  const inspect=async()=>{let h;try{h=await this.send(new HeadObjectCommand({Bucket:this.bucket,Key:key,ExpectedBucketOwner:this.owner}),signal);}
   catch(e){if((e as any).name==='NotFound'&&(e as any).$metadata?.httpStatusCode===404)return null;throw e;}
   if(!version(h.VersionId)||h.DeleteMarker||h.ContentLength!==bytes.length||h.ServerSideEncryption!=='AES256')throw Error('immutable object conflict');
   const existing=await this.read(key,h.VersionId,signal);if(!existing.equals(bytes))throw Error('immutable object bytes conflict');return h.VersionId;};
  if(this.attemptedPublications.has(key)){
   const prior=await inspect();if(prior)return prior;
   throw Error('prior object publication unconfirmed');
  }
  if(this.writes>=this.limits.writes)throw Error('adaptive publication count exceeded');
  // A missing object's HEAD is 403 for principals without ListBucket. Let S3
  // test absence atomically in the one authorized create request instead.
  this.writes++;this.attemptedPublications.add(key);
  const checksum=Buffer.from(contentHash(bytes).slice(7),'hex').toString('base64');let result;
  try{result=await this.send(new PutObjectCommand({Bucket:this.bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:this.owner,
   ServerSideEncryption:'AES256',ContentType:'application/json',ChecksumSHA256:checksum}),signal);}
  catch(e){if(adaptiveExactReadFailureKind(e)==='AUTH'||signal.aborted)throw e;const found=await inspect();if(!found)throw e;return found;}
  if(!version(result.VersionId)||result.ServerSideEncryption!=='AES256'||result.ChecksumSHA256!==checksum)throw Error('object publication unconfirmed');
  if(!(await this.read(key,result.VersionId,signal)).equals(bytes))throw Error('object publication bytes changed');
  return result.VersionId;
 }
 usage(){return Object.freeze({calls:this.calls,readBytes:this.bytes,writes:this.writes});}
}
