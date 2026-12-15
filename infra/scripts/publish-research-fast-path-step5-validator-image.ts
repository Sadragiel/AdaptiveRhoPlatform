/** One-shot immutable ECR publication authorized by the Step 5 amendment. */
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^\d{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy',repository='adaptive-rho-dev-workers';
const dir=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-validator-image-amendment-20261011');
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const save=(name:string,value:unknown)=>{const path=join(dir,name);assert(!existsSync(path),`record exists: ${name}`);const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const manifestBytes=readFileSync(join(dir,'manifest.json')),packetBytes=readFileSync(join(dir,'packet.json'));
assert.equal(sha(manifestBytes),'sha256:a87d7cba317585b4efc01b7926089ac8012eccc6a6495b8b26b20ef79702c564');
assert.equal(sha(packetBytes),'sha256:2a0947a9dcac2fcaed775bd5b3a6478e3d14300b3557b28788ff371b5b67c3b5');
const packet=JSON.parse(packetBytes.toString()),local=JSON.parse(execFileSync('docker',['image','inspect',`adaptive-rho-validator:research-fast-path-step5-cf8b9982f96d4ce1af59bd63a371b4d5`],{encoding:'utf8',windowsHide:true,maxBuffer:16e6}))[0];
assert.equal(local.Id,packet.publication.expectedDigest);assert.equal(local.Descriptor.mediaType,'application/vnd.oci.image.manifest.v1+json');
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
try{cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${packet.publication.tag}`]);assert.fail('immutable tag already exists');}
catch(error:any){const text=String(error?.stderr??error?.message??error);assert(text.includes('ImageNotFoundException'),'unexpected ECR preflight failure');}
const registry=`${account}.dkr.ecr.${region}.amazonaws.com`,remote=`${registry}/${repository}:${packet.publication.tag}`;
const intentHash=save('publication.intent.json',{schemaVersion:'research-fast-path.step5-validator-image-publication.1',kind:'intent',repository,tag:packet.publication.tag,
 expectedDigest:packet.publication.expectedDigest,mediaType:local.Descriptor.mediaType,at:new Date().toISOString()});
const password=execFileSync('aws',['ecr','get-login-password','--profile',profile,'--region',region],{windowsHide:true,timeout:90000,maxBuffer:2e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
const login=spawnSync('docker',['login','--username','AWS','--password-stdin',registry],{input:password,encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:2e6});
assert.equal(login.status,0,login.stderr||'docker login failed');
execFileSync('docker',['tag',local.Id,remote],{windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
const pushed=execFileSync('docker',['push',remote],{encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64e6,stdio:['ignore','pipe','pipe']});
assert(pushed.includes(`digest: ${packet.publication.expectedDigest}`),'docker push digest mismatch');
const readback=cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${packet.publication.tag}`]).imageDetails;
assert.equal(readback.length,1);assert.equal(readback[0].imageDigest,packet.publication.expectedDigest);
const ack={schemaVersion:'research-fast-path.step5-validator-image-publication.1',kind:'ack',repository,tag:packet.publication.tag,
 digest:readback[0].imageDigest,manifestMediaType:readback[0].imageManifestMediaType,imageSizeInBytes:readback[0].imageSizeInBytes,
 intentHash,exactReadback:true,at:new Date().toISOString(),awsWrites:1};
const ackHash=save('publication.ack.json',ack);console.log(JSON.stringify({status:'PASS',ackHash,digest:ack.digest,mediaType:ack.manifestMediaType,awsWrites:1},null,2));
