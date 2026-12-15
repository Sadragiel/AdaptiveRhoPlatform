/** Exact read-only adoption of an already published immutable finalizer ZIP. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {GetObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [packetRelative,sourceCampaign,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(sourceCampaign??'',/^v2-adaptive-e2e-[0-9]{14}$/);
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;};
const packetBytes=readFileSync(within(packetRelative)),sha=(v:Uint8Array|string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),packetHash=sha(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
const base=resolve(root,'artifacts/research-fast-path/20261009-simplified-path'),sourcePath=join(base,`qualified-e2e-${sourceCampaign}`,'finalizer-zip','publish-ack.json');assert(existsSync(sourcePath));
const source=JSON.parse(readFileSync(sourcePath,'utf8')),zip=readFileSync(within(packet.artifacts.finalizerZip.path));assert.equal(sha(zip),packet.artifacts.finalizerZip.sha256);assert.equal(source.sha256,packet.artifacts.finalizerZip.sha256);assert.equal(source.bytes,zip.length);
const account=packet.context.account,bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,expectedKey=`scientific-v2/finalizer/${source.sha256.slice(7)}.zip`;assert.equal(source.key,expectedKey);
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const assumed=cli(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','qualified-finalizer-adoption','--duration-seconds','900']).Credentials;
const s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:assumed.AccessKeyId,secretAccessKey:assumed.SecretAccessKey,sessionToken:assumed.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:30000}});
const out=join(base,`qualified-e2e-${packet.context.campaignId}`,'finalizer-zip');mkdirSync(out,{recursive:true});const ackPath=join(out,'publish-ack.json');assert(!existsSync(ackPath));
async function main(){try{const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:source.key,VersionId:source.versionId,ExpectedBucketOwner:account}));assert(got.Body);const body=Buffer.from(await got.Body.transformToByteArray());assert.equal(got.VersionId,source.versionId);assert.deepEqual(body,zip);assert.equal(sha(body),source.sha256);
 const ack={schemaVersion:'research-fast-path.finalizer-zip-publication.1',packetSha256:packetHash,key:source.key,versionId:source.versionId,sha256:source.sha256,bytes:body.length,adoptedFrom:{campaignId:sourceCampaign,packetSha256:source.packetSha256},exactReadback:true,awsWrites:0,at:new Date().toISOString()};
 const fd=openSync(ackPath,'wx',0o600);try{writeSync(fd,JSON.stringify(ack,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}console.log(JSON.stringify({status:'PASS_ADOPTED',sha256:source.sha256,versionId:source.versionId,awsWrites:0},null,2));
}finally{s3.destroy();}}
main().catch(error=>{console.error(error);process.exitCode=1;});
