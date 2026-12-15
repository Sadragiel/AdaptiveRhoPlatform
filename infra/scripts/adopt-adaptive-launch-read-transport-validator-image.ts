/** Exact read-only adoption of the separately published campaign validator image. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';

const root=resolve(__dirname,'../..');
const packetRelative='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-qualified-packet.json';
const packetBytes=readFileSync(join(root,packetRelative));
const packet=JSON.parse(packetBytes.toString('utf8'));
const packetSha256='sha256:'+createHash('sha256').update(packetBytes).digest('hex');
assert.equal(packetSha256,'sha256:294ca35c433aec6c6b53d133d16fa0027ea76e9c790f2fcb968093e6db8ec5d0');
assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetSha256);
const manifestBytes=readFileSync(join(root,packet.artifacts.validatorImageManifest.path));
assert.equal('sha256:'+createHash('sha256').update(manifestBytes).digest('hex'),packet.artifacts.validatorImageManifest.sha256);
const manifest=JSON.parse(manifestBytes.toString('utf8'));
const raw=execFileSync('aws',['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageTag=${manifest.remoteTag}`,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
const found=JSON.parse(raw).imageDetails?.[0];
assert.equal(found?.imageDigest,manifest.imageDigest);
const ackPath=join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'validator-image','publish-ack.json');
assert(!existsSync(ackPath));mkdirSync(dirname(ackPath),{recursive:true});
const ack={schemaVersion:'research-fast-path.validator-image-publication.1',packetSha256,imageDigest:manifest.imageDigest,remote:`${packet.context.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers:${manifest.remoteTag}`,imageManifestSha256:packet.artifacts.validatorImageManifest.sha256,exactReadback:true,adoptedFrom:'adaptive-launch-read-transport-recovery-20261119-execution/validator-image',awsWrites:0,at:new Date().toISOString()};
const fd=openSync(ackPath,'wx',0o600);try{writeSync(fd,JSON.stringify(ack,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({status:'PASS_ADOPTED',imageDigest:manifest.imageDigest,awsWrites:0},null,2));
