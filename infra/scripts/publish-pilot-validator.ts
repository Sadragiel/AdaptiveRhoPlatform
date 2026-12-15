/** Publish or verify only the immutable resolved pilot validator image. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';

const [mode,account,...rest]=process.argv.slice(2);assert.equal(rest.length,0);assert(['preflight','publish','verify'].includes(mode));assert.match(account??'',/^\d{12}$/);
const root=resolve(__dirname,'../..'),name='adaptive-upstream-validator-13b45410469bcdb98b61967f7176f1a5',dir=join(root,'artifacts/step14b',name);
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')),verified=JSON.parse(readFileSync(join(dir,'image-local-verified.json'),'utf8'));
assert.equal(verified.scopeHash,manifest.scopeHash);assert.equal(verified.campaign,manifest.campaign);assert.equal(verified.manifestDigest,'sha256:08f9c709654d3b47ba394fd24537b00e89fb5468f0343de36396093e74fc9b68');
const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,repo='adaptive-rho-dev-workers',target=`${registry}/${repo}:${manifest.imageTag}`;
const run=(bin:string,args:string[],input?:string,timeout=30000)=>execFileSync(bin,args,{encoding:'utf8',input,timeout,windowsHide:true,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
const aws=(args:string[])=>JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));
const save=(name:string,value:unknown)=>{const path=join(dir,name);if(!existsSync(path))writeFileSync(path,JSON.stringify(value,null,2),{flag:'wx'});};
const identity=aws(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const repository=aws(['ecr','describe-repositories','--repository-names',repo]).repositories[0];assert.equal(repository.imageTagMutability,'IMMUTABLE');
let found=aws(['ecr','list-images','--repository-name',repo]).imageIds.filter((x:any)=>x.imageTag===manifest.imageTag);assert(found.length<=1);
if(mode==='preflight'){console.log(JSON.stringify({status:'PASS',tag:manifest.imageTag,present:found.length,digest:verified.manifestDigest,writes:0}));process.exit(0);}
if(!found.length){
 assert.equal(mode,'publish','validator tag absent');assert(!existsSync(join(dir,'publication-intent.json')),'uncertain prior push; verify/reconcile only');
 const docker=JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8'));assert.equal(docker.credsStore,'desktop');
 let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
 try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
 run('docker',['tag',verified.manifestDigest,target]);save('publication-intent.json',{at:new Date().toISOString(),tag:manifest.imageTag,digest:verified.manifestDigest});
 run('docker',['push',target],undefined,180000);save('publication-ack.json',{at:new Date().toISOString(),pushExitCode:0});
 found=aws(['ecr','list-images','--repository-name',repo]).imageIds.filter((x:any)=>x.imageTag===manifest.imageTag);
}
assert.equal(found.length,1);assert.equal(found[0].imageDigest,verified.manifestDigest);
const got=aws(['ecr','batch-get-image','--repository-name',repo,'--image-ids',`imageDigest=${verified.manifestDigest}`]);assert.equal(got.failures.length,0);assert.equal(got.images.length,1);
const bytes=Buffer.from(got.images[0].imageManifest);assert.equal(contentHash(bytes),verified.manifestDigest);assert.equal(JSON.parse(bytes.toString()).config.digest,verified.configDigest);
const receipt={at:new Date().toISOString(),tag:manifest.imageTag,digest:verified.manifestDigest,configDigest:verified.configDigest,scopeHash:manifest.scopeHash,verifiedByEcrReadback:true,deployed:false,invoked:false};
save('publication-verified.json',receipt);console.log(JSON.stringify(receipt));
