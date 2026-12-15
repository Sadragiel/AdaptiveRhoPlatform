import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import type {AwsCredentialIdentityProvider} from '@smithy/types';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch,type AdaptiveInput} from './adaptive-task-lifecycle.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

const version=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1024&&v!=='null'&&!/[\x00-\x1f\x7f]/.test(v);
/** Explicit endpoint and provider prevent operator profiles, SDK endpoint envs or
 * cross-region redirects from silently changing the approved storage target. */
export function adaptiveWorkerS3(credentials:AwsCredentialIdentityProvider) {
  return new S3Client({credentials,region:'us-east-1',endpoint:'https://s3.us-east-1.amazonaws.com',maxAttempts:1,
    followRegionRedirects:false,forcePathStyle:false,useFipsEndpoint:false,useDualstackEndpoint:false});
}

export class AdaptiveWorkerArtifacts {
  private readonly dispatch;private putAttempted=false;
  constructor(private readonly s3:S3Client,dispatch:string){this.dispatch=parseAdaptiveDispatch(dispatch);}
  private async configured() {
    if(await this.s3.config.region()!=='us-east-1'||await this.s3.config.maxAttempts()!==1)throw Error('adaptive S3 must be regional with retries disabled');
  }
  private async read(ref:AdaptiveInput,maximum:number,signal:AbortSignal):Promise<Buffer> {
    if(!version(ref.version)||!Number.isSafeInteger(ref.bytes)||ref.bytes<1||ref.bytes>maximum)throw Error('adaptive object version/size invalid');
    return adaptiveBounded(signal,30000,async bounded=>{
      const r=await this.s3.send(new GetObjectCommand({Bucket:this.dispatch.runtime.bucket,Key:ref.key,VersionId:ref.version,
        ExpectedBucketOwner:this.dispatch.runtime.cluster.split(':')[4]}),{abortSignal:bounded});
      const stream=r.Body as (AsyncIterable<Uint8Array>&{destroy?:()=>void})|undefined;
      try{
        if(r.VersionId!==ref.version||r.DeleteMarker||r.ContentLength!==ref.bytes||!stream)throw Error('adaptive object metadata mismatch');
        const chunks:Uint8Array[]=[];let total=0;
        for await(const chunk of stream){bounded.throwIfAborted();if(!(chunk instanceof Uint8Array))throw Error('invalid adaptive object stream');
          total+=chunk.length;if(total>ref.bytes)throw Error('adaptive object oversized');chunks.push(chunk);}
        bounded.throwIfAborted();const bytes=Buffer.concat(chunks);
        if(total!==ref.bytes||contentHash(bytes)!==ref.sha256)throw Error('adaptive object integrity mismatch');return bytes;
      }finally{stream?.destroy?.();}
    });
  }
  async input(signal:AbortSignal):Promise<Buffer> {
    await this.configured();signal.throwIfAborted();return this.read(this.dispatch.input,12*1024*1024,signal);
  }
  /** Trusted collector read of a scoped immutable locator; no publication. */
  async readResult(ref:AdaptiveInput,signal:AbortSignal):Promise<Buffer> {
    ref={...ref};await this.configured();signal.throwIfAborted();const d=this.dispatch;
    if(typeof ref.sha256!=='string'||ref.sha256.length!==71||!/^sha256:[a-f0-9]{64}$/.test(ref.sha256)||
      ref.key!==`adaptive/${d.campaign}/${d.epochId}/results/${d.token}/${ref.sha256.slice(7)}.json`)throw Error('unbound adaptive result read');
    return this.read(ref,5*1024*1024,signal);
  }
  /** Publish once. Even a timeout/409/412 does not authorize a second PUT. A
   * trusted collector can later inspect an orphan, never count it automatically. */
  async result(bytes:Uint8Array,signal:AbortSignal):Promise<AdaptiveInput> {
    await this.configured();signal.throwIfAborted();
    if(this.putAttempted)throw Error('adaptive result publication is single-attempt');
    const copy=Buffer.from(bytes),d=this.dispatch,sha256=contentHash(copy);
    if(copy.length<1||copy.length>5*1024*1024)throw Error('adaptive result oversized');
    const ref={key:`adaptive/${d.campaign}/${d.epochId}/results/${d.token}/${sha256.slice(7)}.json`,version:'',sha256,bytes:copy.length};
    this.putAttempted=true;
    const r=await adaptiveBounded(signal,30000,bounded=>this.s3.send(new PutObjectCommand({Bucket:d.runtime.bucket,Key:ref.key,Body:copy,
      IfNoneMatch:'*',ExpectedBucketOwner:d.runtime.cluster.split(':')[4],ServerSideEncryption:'AES256',ContentType:'application/json',
      ChecksumSHA256:Buffer.from(sha256.slice(7),'hex').toString('base64')}),{abortSignal:bounded}));
    if(!version(r.VersionId)||r.ChecksumSHA256!==Buffer.from(sha256.slice(7),'hex').toString('base64')||r.ServerSideEncryption!=='AES256')
      throw Error('adaptive result publication unverified');
    ref.version=r.VersionId;await this.read(ref,5*1024*1024,signal);return ref;
  }
}
