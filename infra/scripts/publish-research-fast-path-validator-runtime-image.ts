/** Publish the exact locally verified campaign-bound validator image once. */
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy',repository='adaptive-rho-dev-workers';
const dir=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-validator-runtime-image-20261106');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const save=(name:string,value:unknown)=>{const path=join(dir,name);assert(!existsSync(path));const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{
 encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'},
}).trim();return raw?JSON.parse(raw):{};};
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
assert.equal(manifest.schemaVersion,'research-fast-path.campaign-bound-validator-image.1');
assert.equal(manifest.campaign,'v2-adaptive-e2e-20261106130000');
assert.equal(manifest.published,false);assert.match(manifest.imageDigest,/^sha256:[a-f0-9]{64}$/);
const local=JSON.parse(execFileSync('docker',['image','inspect',manifest.localTag],{encoding:'utf8',windowsHide:true,maxBuffer:16e6}))[0];
assert.equal(local.Id,manifest.imageDigest);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');
assert.equal(local.Descriptor.mediaType,'application/vnd.oci.image.manifest.v1+json');
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
try{cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${manifest.remoteTag}`]);assert.fail('immutable tag exists');}
catch(error:any){assert(String(error?.stderr??error?.message??error).includes('ImageNotFoundException'),'unexpected ECR preflight failure');}
const registry=`${account}.dkr.ecr.${region}.amazonaws.com`,remote=`${registry}/${repository}:${manifest.remoteTag}`;
const intentHash=save('publication.intent.json',{operation:'ECRPutImage',repository,tag:manifest.remoteTag,expectedDigest:manifest.imageDigest,mediaType:local.Descriptor.mediaType,at:new Date().toISOString()});
const password=execFileSync('aws',['ecr','get-login-password','--profile',profile,'--region',region],{windowsHide:true,timeout:90000,maxBuffer:2e6,stdio:['ignore','pipe','pipe']});
const login=spawnSync('docker',['login','--username','AWS','--password-stdin',registry],{input:password,encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:2e6});assert.equal(login.status,0,login.stderr);
execFileSync('docker',['tag',local.Id,remote],{windowsHide:true,timeout:30000});
const pushed=execFileSync('docker',['push',remote],{encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64e6,stdio:['ignore','pipe','pipe']});assert(pushed.includes(`digest: ${manifest.imageDigest}`));
const readback=cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${manifest.remoteTag}`]).imageDetails;assert.equal(readback.length,1);assert.equal(readback[0].imageDigest,manifest.imageDigest);
const ackHash=save('publication.ack.json',{operation:'ECRPutImage',repository,tag:manifest.remoteTag,digest:manifest.imageDigest,manifestMediaType:readback[0].imageManifestMediaType,imageSizeInBytes:readback[0].imageSizeInBytes,intentHash,exactReadback:true,awsWrites:1,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',digest:manifest.imageDigest,tag:manifest.remoteTag,ackHash,awsWrites:1},null,2));
