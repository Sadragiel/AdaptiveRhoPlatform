/** Publish the single campaign-bound validator image once with exact digest readback. */
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^\d{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy',repository='adaptive-rho-dev-workers',dir=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-resilient-pilot-validator-20261103');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const save=(name:string,value:unknown)=>{const path=join(dir,name);assert(!existsSync(path));const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')),local=JSON.parse(execFileSync('docker',['image','inspect',manifest.localTag],{encoding:'utf8',windowsHide:true,maxBuffer:16e6}))[0];
assert.equal(local.Id,'sha256:dc29d47ba77cd5d422556f03482f9c32854434e8450ae9b431ba34feb4d6273f');assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Descriptor.mediaType,'application/vnd.oci.image.manifest.v1+json');
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
try{cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${manifest.remoteTag}`]);assert.fail('immutable tag exists');}catch(error:any){assert(String(error?.stderr??error?.message??error).includes('ImageNotFoundException'),'unexpected ECR preflight failure');}
const registry=`${account}.dkr.ecr.${region}.amazonaws.com`,remote=`${registry}/${repository}:${manifest.remoteTag}`,intentHash=save('publication.intent.json',{operation:'ECRPutImage',repository,tag:manifest.remoteTag,expectedDigest:local.Id,mediaType:local.Descriptor.mediaType,at:new Date().toISOString()});
const password=execFileSync('aws',['ecr','get-login-password','--profile',profile,'--region',region],{windowsHide:true,timeout:90000,maxBuffer:2e6,stdio:['ignore','pipe','pipe']}),login=spawnSync('docker',['login','--username','AWS','--password-stdin',registry],{input:password,encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:2e6});assert.equal(login.status,0,login.stderr);
execFileSync('docker',['tag',local.Id,remote],{windowsHide:true,timeout:30000});const pushed=execFileSync('docker',['push',remote],{encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64e6,stdio:['ignore','pipe','pipe']});assert(pushed.includes(`digest: ${local.Id}`));
const readback=cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${manifest.remoteTag}`]).imageDetails;assert.equal(readback.length,1);assert.equal(readback[0].imageDigest,local.Id);
const ackHash=save('publication.ack.json',{operation:'ECRPutImage',repository,tag:manifest.remoteTag,digest:local.Id,manifestMediaType:readback[0].imageManifestMediaType,imageSizeInBytes:readback[0].imageSizeInBytes,intentHash,exactReadback:true,awsWrites:1,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',digest:local.Id,tag:manifest.remoteTag,ackHash,awsWrites:1},null,2));
