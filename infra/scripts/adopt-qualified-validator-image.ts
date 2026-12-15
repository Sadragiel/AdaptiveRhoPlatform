/** Exact read-only adoption of an already published campaign validator image
 * into the canonical packet journal. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [packetRelative,sourceAckRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;},sha=(v:Uint8Array|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const packetBytes=readFileSync(within(packetRelative)),packetHash=sha(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
const manifestBytes=readFileSync(within(packet.artifacts.validatorImageManifest.path));assert.equal(sha(manifestBytes),packet.artifacts.validatorImageManifest.sha256);
const manifest=JSON.parse(manifestBytes.toString('utf8')),source=JSON.parse(readFileSync(within(sourceAckRelative),'utf8'));
assert.equal(source.proposalHash,'sha256:d77634fd3f180d63d725d12c818af58feca4cfa6d4cc2a8b55033a3d3a9489f5');assert.equal(source.imageDigest,manifest.imageDigest);
const raw=execFileSync('aws',['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageTag=${manifest.remoteTag}`,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}),found=JSON.parse(raw).imageDetails?.[0];assert.equal(found?.imageDigest,manifest.imageDigest);
const out=join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'validator-image'),ack=join(out,'publish-ack.json');assert(!existsSync(ack));mkdirSync(out,{recursive:true});
const value={schemaVersion:'research-fast-path.validator-image-publication.1',packetSha256:packetHash,imageDigest:manifest.imageDigest,
 remote:`${packet.context.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers:${manifest.remoteTag}`,imageManifestSha256:packet.artifacts.validatorImageManifest.sha256,
 adoptedFrom:sourceAckRelative,exactReadback:true,awsWrites:0,at:new Date().toISOString()},fd=openSync(ack,'wx',0o600);
try{writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({status:'PASS_ADOPTED',imageDigest:manifest.imageDigest,awsWrites:0},null,2));
