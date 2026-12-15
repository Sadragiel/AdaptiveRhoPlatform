import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {GetObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [packetRelative,sourceAckRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..'),within=(path:string)=>{const full=resolve(root,path);assert(full.startsWith(root+sep));return full;},sha=(body:Buffer)=>'sha256:'+createHash('sha256').update(body).digest('hex');
const packetBytes=readFileSync(within(packetRelative)),packetHash=sha(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
const source=JSON.parse(readFileSync(within(sourceAckRelative),'utf8'));assert.equal(source.sha256,packet.artifacts.finalizerZip.sha256);assert.equal(source.key,`scientific-v2/finalizer/${source.sha256.slice(7)}.zip`);assert.match(source.versionId,/^[A-Za-z0-9._-]+$/);
const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],{encoding:'utf8',windowsHide:true,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const client=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:30000}});
async function main(){try{const local=readFileSync(within(packet.artifacts.finalizerZip.path));assert.equal(sha(local),source.sha256);assert.equal(local.length,source.bytes);let evidence:any;
 try{const got=await client.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${packet.context.account}-us-east-1`,Key:source.key,VersionId:source.versionId,ExpectedBucketOwner:packet.context.account}));assert(got.Body);assert.equal(got.VersionId,source.versionId);const body=Buffer.from(await got.Body.transformToByteArray());assert.deepEqual(body,local);evidence={kind:'exact-s3-version',versionId:got.VersionId};}
 catch(error:any){assert(String(error?.name??error).includes('AccessDenied'),'unexpected finalizer artifact read failure');const raw=execFileSync('aws',['lambda','get-function','--function-name','adaptive-rho-dev-scientific-finalizer','--qualifier','20','--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}),fn=JSON.parse(raw);assert.equal(fn.Configuration.State,'Active');assert.equal(fn.Configuration.LastUpdateStatus,'Successful');assert.equal(fn.Configuration.CodeSha256,Buffer.from(source.sha256.slice(7),'hex').toString('base64'));evidence={kind:'exact-active-qualified-lambda-code',functionArn:fn.Configuration.FunctionArn,codeSha256:fn.Configuration.CodeSha256,s3VersionId:source.versionId};}
 const out=join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'finalizer-zip'),ack=join(out,'publish-ack.json');assert(!existsSync(ack));mkdirSync(dirname(ack),{recursive:true});writeFileSync(ack,JSON.stringify({schemaVersion:'research-fast-path.finalizer-zip-publication.1',packetSha256:packetHash,key:source.key,versionId:source.versionId,sha256:source.sha256,bytes:source.bytes,adoptedFrom:{packetSha256:source.packetSha256},evidence,awsWrites:0,at:new Date().toISOString()},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({status:'PASS_ADOPTED',sha256:source.sha256,versionId:source.versionId,evidence:evidence.kind,awsWrites:0}));}finally{client.destroy();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
