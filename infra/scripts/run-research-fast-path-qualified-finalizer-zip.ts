/** Durable publication/reconciliation for the one packet-bound finalizer ZIP. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {GetObjectCommand,ListObjectVersionsCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [command,packetRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(['publish','reconcile'].includes(command));
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
assert(packetRelative&&!packetRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(packetRelative));
const within=(relative:string)=>{const path=resolve(root,relative);assert(path.startsWith(root+sep));return path;};
const packetBytes=readFileSync(within(packetRelative)),sha=(value:Uint8Array|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const packetSha256=sha(packetBytes);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetSha256);
const packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8'))),zip=readFileSync(within(packet.artifacts.finalizerZip.path));
assert.equal(sha(zip),packet.artifacts.finalizerZip.sha256);assert(zip.length>0&&zip.subarray(0,2).toString('binary')==='PK');
const digest=packet.artifacts.finalizerZip.sha256,bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,key=`scientific-v2/finalizer/${digest.slice(7)}.zip`;
const out=resolve(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'finalizer-zip');mkdirSync(out,{recursive:true});
const intentPath=join(out,'publish-intent.json'),ackPath=join(out,'publish-ack.json'),writeOnce=(path:string,value:unknown)=>{assert(!existsSync(path),`record already exists: ${path}`);const fd=openSync(path,'wx',0o600);try{writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}};
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const assumed=cli(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','qualified-finalizer-zip','--duration-seconds','900']).Credentials;
assert(assumed.AccessKeyId&&assumed.SecretAccessKey&&assumed.SessionToken);
const s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:assumed.AccessKeyId,secretAccessKey:assumed.SecretAccessKey,sessionToken:assumed.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:30000}});
const readback=async(versionId:string)=>{const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:versionId,ExpectedBucketOwner:account}));assert(got.Body);const body=Buffer.from(await got.Body.transformToByteArray());assert.equal(got.VersionId,versionId);assert.equal(sha(body),digest);assert.deepEqual(body,zip);return body.length;};
async function main(){try{
 if(command==='reconcile'){
  assert(existsSync(intentPath));if(existsSync(ackPath)){const ack=JSON.parse(readFileSync(ackPath,'utf8'));await readback(ack.versionId);console.log(JSON.stringify({status:'PASS_RECONCILED',sha256:digest,awsWrites:0}));process.exit(0);}
  const listed=await s3.send(new ListObjectVersionsCommand({Bucket:bucket,Prefix:key,ExpectedBucketOwner:account,MaxKeys:10}));
  const exact=(listed.Versions??[]).filter(row=>row.Key===key&&row.VersionId&&row.VersionId!=='null');const matches=[] as {versionId:string;bytes:number}[];
  for(const row of exact){try{matches.push({versionId:row.VersionId!,bytes:await readback(row.VersionId!)});}catch{/* Ignore non-matching immutable versions. */}}
  assert.equal(matches.length,1,'pending finalizer ZIP publication is absent or ambiguous');const match=matches[0];
  writeOnce(ackPath,{schemaVersion:'research-fast-path.finalizer-zip-publication.1',packetSha256,key,versionId:match.versionId,sha256:digest,bytes:match.bytes,reconciled:true,at:new Date().toISOString()});
  console.log(JSON.stringify({status:'PASS_RECONCILED',sha256:digest,versionId:match.versionId,awsWrites:0}));process.exit(0);
 }
 assert(!existsSync(intentPath)&&!existsSync(ackPath));writeOnce(intentPath,{schemaVersion:'research-fast-path.finalizer-zip-publication-intent.1',packetSha256,key,sha256:digest,bytes:zip.length,at:new Date().toISOString()});
 const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:zip,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/zip',ChecksumSHA256:Buffer.from(digest.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');
 const bytes=await readback(put.VersionId);writeOnce(ackPath,{schemaVersion:'research-fast-path.finalizer-zip-publication.1',packetSha256,key,versionId:put.VersionId,sha256:digest,bytes,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});
 console.log(JSON.stringify({status:'PASS',sha256:digest,versionId:put.VersionId,awsWrites:1}));
}finally{s3.destroy();}}
main().catch(error=>{console.error(error);process.exitCode=1;});
