/** Publish ONLY the approved immutable scope-overlay image. No rebuild,
 * deletion, deployment, IAM change or invocation. Uncertain push is never replayed. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const [mode,account,packet,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(packet===undefined||packet==='observer-repair');const repair=packet==='observer-repair';assert(['publish','verify'].includes(mode));assert.match(account??'',/^\d{12}$/);
const dir=resolve(__dirname,'../../artifacts/step14b/'+(repair?'observer-repair-74484543a86f468d9a9264ac4884a266':'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56'));
const prepared=repair?JSON.parse(readFileSync(join(dir,'image-local-verified.json'),'utf8')):null,manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
const digest=repair?prepared.manifestDigest:'sha256:d93f5df247d29da6ec9fc5fa36c6e95db8325b6bee97783eb441b1cef9286421',config=repair?prepared.configDigest:'sha256:7df70f26a7d6634b1095d5bf78306befbf7783fe1a88395220fa1aac77c7a33f';
const tag=manifest.imageTag,repo='adaptive-rho-dev-workers',registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`,target=registry+'/'+repo+':'+tag;
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');let operation='local';
function save(name:string,v:unknown){const fd=openSync(join(dir,name),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
function run(bin:string,args:string[],input?:string,timeout=30000){operation=bin+':'+args.slice(0,2).join(':');return execFileSync(bin,args,{encoding:'utf8',input,timeout,windowsHide:true,maxBuffer:16e6,stdio:['pipe','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});}
function aws(args:string[]){return JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));}
try{
 assert(existsSync(join(dir,'APPROVAL.md')));assert.equal(contentHash(readFileSync(join(dir,'validator-package/validator-scope.json'))),manifest.scopeHash);
 if(repair){assert.equal(prepared.campaign,manifest.campaign);assert.equal(prepared.scopeHash,manifest.scopeHash);assert.equal(prepared.awsCalls,0);assert(prepared.unchangedConfig&&prepared.baseLayersPreserved);}
 const preflights=readdirSync(dir).filter(n=>n.startsWith(repair?'preflight-baseline-complete-':'preflight-complete-')).map(n=>JSON.parse(readFileSync(join(dir,n),'utf8'))).filter(p=>p.complete).sort((a,b)=>Date.parse(b.completedAt)-Date.parse(a.completedAt));
 assert(preflights.length&&Date.now()-Date.parse(preflights[0].completedAt)<20*60000,'fresh preflight required');
 const local=JSON.parse(run('docker',['image','inspect',digest]))[0];assert.equal(local.Id,digest);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');assert.equal(local.Config.User,'65532:65532');
 const old=JSON.parse(run('docker',['image','inspect',repair?manifest.oldValidatorDigest:'sha256:9bd83aa0ba2eecd657190902fff7d148ac16605c7282c0cf9788d8300adcdd3c']))[0];
 assert.deepEqual(local.Config,old.Config);assert.deepEqual(local.RootFS.Layers.slice(0,-1),old.RootFS.Layers);assert.equal(local.RootFS.Layers.length,old.RootFS.Layers.length+1);
 const identity=aws(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const repository=aws(['ecr','describe-repositories','--repository-names',repo]).repositories;assert.equal(repository.length,1);assert.equal(repository[0].imageTagMutability,'IMMUTABLE');assert.equal(repository[0].imageTagMutabilityExclusionFilters?.length??0,0);
 const inventory=aws(['ecr','list-images','--repository-name',repo]).imageIds;const present=inventory.filter((i:any)=>i.imageTag===tag);assert(present.length<=1);
 if(!present.length){
  assert.equal(mode,'publish','tag not present');assert(!existsSync(join(dir,'image-publication-intent.json')),'uncertain push: reconcile, never replay');
  const dockerConfig=JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8'));assert.equal(dockerConfig.credsStore,'desktop','protected credential store required');
  let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);
  try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}
  run('docker',['tag',digest,target]);
  save('image-publication-intent.json',{at:new Date().toISOString(),tag,manifestDigest:digest,configDigest:config});
  console.log('Pushing approved image once; existing layers may be reused.');run('docker',['push',target],undefined,180000);
  save('image-publication-ack.json',{at:new Date().toISOString(),tag,pushExitCode:0});
 }else assert.equal(present[0].imageDigest,digest,'existing tag differs; never overwrite');
 const got=aws(['ecr','describe-images','--repository-name',repo,'--image-ids','imageTag='+tag]).imageDetails;assert.equal(got.length,1);assert.equal(got[0].imageDigest,digest);
 const response=aws(['ecr','batch-get-image','--repository-name',repo,'--image-ids','imageDigest='+digest]);assert.equal(response.failures.length,0);assert.equal(response.images.length,1);
 const bytes=Buffer.from(response.images[0].imageManifest);assert.equal(contentHash(bytes),digest);assert.equal(JSON.parse(bytes.toString()).config.digest,config);
 const receipt={at:new Date().toISOString(),tag,manifestDigest:digest,configDigest:config,verifiedByEcrReadback:true,deployed:false,invoked:false};
 if(!existsSync(join(dir,'image-publication-verified.json')))save('image-publication-verified.json',receipt);
 else {const prior=JSON.parse(readFileSync(join(dir,'image-publication-verified.json'),'utf8'));assert.equal(prior.manifestDigest,digest);assert.equal(prior.configDigest,config);save('image-reverified-'+randomUUID()+'.json',receipt);}
 console.log(scrub(receipt));
}catch(e:any){const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-image-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;}
