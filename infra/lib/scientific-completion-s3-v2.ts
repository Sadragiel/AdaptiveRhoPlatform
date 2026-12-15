import {HeadObjectCommand,GetObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import {scientificStagesV2,scientificWorkKeyV2,parseStageArtifactV2,type StageArtifactV2} from './scientific-work-contract-v2.js';
import {contentHash} from './cloud-worker-contract.js';

/** Discover current insert-only manifest, then read THAT exact immutable version.
 * No listing, no writes, no swallowing AccessDenied as 'not ready'. Maximum256KiB.
 */
export function scientificCompletionS3V2(client:S3Client,scope:{account:string;campaignId:string;configurationHash:string}){
 const s={...scope};if(!/^[0-9]{12}$/.test(s.account))throw Error('invalid completion bucket owner');
 const keys=new Set(scientificStagesV2.map(stage=>scientificWorkKeyV2(s.campaignId,s.configurationHash,stage)+'/manifest.json'));
 const bucket=`adaptive-rho-dev-artifacts-${s.account}-us-east-1`;
 return async(key:string,signal:AbortSignal)=>{
  signal.throwIfAborted();if(!keys.has(key))throw Error('manifest outside campaign');
  if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')throw Error('invalid completion S3 configuration');
  let head;
  try{head=await client.send(new HeadObjectCommand({Bucket:bucket,Key:key,ExpectedBucketOwner:s.account}),{abortSignal:signal});}
  catch(e:any){if(e?.$metadata?.httpStatusCode===404&&['NotFound','NoSuchKey'].includes(e?.name))return null;throw e;}
  if(!head.VersionId||head.VersionId==='null'||!Number.isSafeInteger(head.ContentLength)||head.ContentLength!<1||head.ContentLength!>262144)
   throw Error('invalid immutable completion manifest');
  return readManifestVersion(client,s.account,key,head.VersionId,signal,head.ContentLength);
 };
}

/** Read a committed ready receipt's exact immutable manifest without using a
 * prefix listing or an ambiguous HEAD on a potentially absent key. */
export async function readScientificCompletionManifestVersionV2(client:S3Client,
 scope:{account:string;campaignId:string;configurationHash:string},
 receipt:StageArtifactV2,signal:AbortSignal,
){
 const artifact=parseStageArtifactV2(receipt,scope.campaignId,scope.configurationHash,'execution');
 return readManifestVersion(client,scope.account,artifact.key,artifact.version_id,signal,undefined,artifact.sha256);
}
async function readManifestVersion(client:S3Client,account:string,key:string,version:string,signal:AbortSignal,length?:number,digest?:string){
 signal.throwIfAborted();
 if(!/^\d{12}$/.test(account)||await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')
  throw Error('invalid completion S3 configuration');
 const bucket='adaptive-rho-dev-artifacts-'+account+'-us-east-1';
 const result=await client.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:version,ExpectedBucketOwner:account}),{abortSignal:signal});
 const stream=result.Body as (AsyncIterable<Uint8Array>&{destroy?:()=>void})|undefined;
 try{
  const size=result.ContentLength;
  if(!stream||result.VersionId!==version||!Number.isSafeInteger(size)||size!<1||size!>262144||(length!==undefined&&size!==length))
   throw Error('completion version read mismatch');
  let total=0;const chunks:Buffer[]=[];
  for await(const chunk of stream){
   signal.throwIfAborted();const bytes=Buffer.from(chunk);total+=bytes.length;
   if(total>size!)throw Error('completion body exceeds bound');
   chunks.push(bytes);
  }
  signal.throwIfAborted();
  if(total!==size)throw Error('truncated completion manifest');
  const bytes=Buffer.concat(chunks);
  if(digest&&contentHash(bytes)!==digest)throw Error('completion manifest digest mismatch');
  return {version,bytes};
 }finally{stream?.destroy?.();}
}

