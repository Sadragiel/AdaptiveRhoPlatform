/** CAMPAIGN-RENEWAL-DEPLOY: exactly two frozen ZIPs, seven settings and one
 * receipt-bound plan. Conditional inserts only; no IAM/deploy/workload APIs. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,ListObjectsV2Command,HeadObjectCommand,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareScientificCampaignRenewalV2,bindRenewedLaunchPlanV2} from '../lib/scientific-campaign-renewal-v2.js';
const [mode,account,packet,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(packet===undefined||packet==='observer-repair');const repair=packet==='observer-repair';assert(['local','preflight','publish','verify'].includes(mode));assert.match(account??'',/^\d{12}$/);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/'+(repair?'observer-repair-74484543a86f468d9a9264ac4884a266':'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56')),receipts=join(dir,'publication');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
let operation='local';
function save(name:string,value:unknown){mkdirSync(receipts,{recursive:true});const fd=openSync(join(receipts,name),'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:8e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function recent(prefix:string,test:(v:any)=>boolean){const all=readdirSync(dir).filter(n=>n.startsWith(prefix)).map(n=>({name:n,value:read(join(dir,n))})).filter(x=>test(x.value));
 assert(all.length,'missing prerequisite evidence '+prefix);const last=all.sort((a,b)=>Date.parse(b.value.completedAt??b.value.at)-Date.parse(a.value.completedAt??a.value.at))[0];
 const age=Date.now()-Date.parse(last.value.completedAt??last.value.at);assert(age>=0&&age<20*60*1000,'stale preflight');return last.name;}
type Item={name:string;kind:'zip'|'setting'|'plan';stage?:string;file?:string;bucket:string;key:string;sha256:string;bytes:number;body:Buffer};
async function main(){
 assert(existsSync(join(dir,'APPROVAL.md')));const manifest=read(join(dir,'manifest.json'));
 const oldDir=join(root,'artifacts/step14b/'+(repair?'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56':'launch-settings-eefd3744-c383-4ae8-8dbc-40a53036f0a9'));
 const oldPlan=read(repair?join(oldDir,'publication/launch-plan.redacted.json'):join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'));
 const oldSettings=read(join(oldDir,'manifest.json'));
 const prepared=prepareScientificCampaignRenewalV2(readFileSync(repair?join(oldDir,'validator-package/validator-scope.json'):join(root,'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523/validator-scope.json')),manifest.sourceScopeHash,oldPlan,
  (repair?oldSettings.settings:oldSettings.objects).map((s:any)=>({...s,file:s.file.split('/').at(-1),body:readFileSync(join(oldDir,s.file))})),manifest.campaign);
 assert.equal(prepared.scopeHash,manifest.scopeHash);assert.deepEqual(Buffer.from(prepared.scopeBytes),readFileSync(join(dir,'validator-package/validator-scope.json')));
 const bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`,cdk=`cdk-hnb659fds-assets-${account}-us-east-1`;
 const items:Item[]=prepared.settings.map(s=>{const m=manifest.settings.find((x:any)=>x.file==='settings/'+s.file);assert(m);assert.equal(m.key,s.key);assert.equal(m.sha256,s.sha256);const body=readFileSync(join(dir,m.file));assert.deepEqual(body,Buffer.from(s.body));return {...s,body,name:s.file,kind:'setting',bucket};});
 for(const [kind,folder,sha,bytes]of [
  ['observer','observer-package-23e0e253901e48d29da31ed74e42771b','528863043311539f9e313f647b90d07932730b87dc7b9d280ded24a5219c5f44',372428],
  ['launching-dispatcher','launching-dispatcher-package-7bd01ab7b14840899e95d61ce7af3023','fa451773b4c9b396e77f2b9b67324537bdb5e632c171ff469fad1a261e16bcbb',279898]] as const){
  const d=join(root,'artifacts/step14b',folder),m=read(join(d,'manifest.json'));assert.equal(m.kind,kind);assert.equal(m.repeatedBuildsMatch,true);
  const body=readFileSync(join(d,'build-1',kind+'.zip'));assert.deepEqual(body,readFileSync(join(d,'build-2',kind+'.zip')));assert.equal(body.length,bytes);assert.equal(contentHash(body),'sha256:'+sha);
  items.push({name:kind,kind:'zip',bucket:cdk,key:`scientific-v2/${kind}/${sha}.zip`,sha256:'sha256:'+sha,bytes,body});
 }
 if(mode==='local'){console.log('Local frozen two ZIPs/seven settings/scope/old-plan bindings PASS; AWS calls0');return;}
 const preflight=recent(repair?'preflight-baseline-complete-':'preflight-complete-',v=>v.complete&&v.campaign===manifest.campaign);
 const rights=recent(repair?'permissions-complete-':'publication-rights-complete-',v=>v.allAllowed===true);
 const id=op(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 operation='configure:export-credentials';const c=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],{encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']}));
 const pub=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','campaign-renewal-publication','--duration-seconds','900']).Credentials;
 const client=(v:any)=>new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:v.AccessKeyId,secretAccessKey:v.SecretAccessKey,sessionToken:v.SessionToken}});
 const artifact=client(c),assets=client(pub),s3=(i:Item)=>i.kind==='zip'?assets:artifact;
 async function verify(i:Item,version?:string){operation=`s3:${version?'GetObjectVersion':'GetObject'} ${i.key}`;
  const got=await s3(i).send(new GetObjectCommand({Bucket:i.bucket,Key:i.key,VersionId:version,ExpectedBucketOwner:account}));
  assert(got.VersionId&&got.VersionId!=='null');if(version)assert.equal(got.VersionId,version);assert.equal(got.ContentLength,i.bytes);assert(got.Body);
  let size=0;const chunks:Buffer[]=[];try{for await(const part of got.Body as AsyncIterable<Uint8Array>){size+=part.length;assert(size<=i.bytes);chunks.push(Buffer.from(part));}}finally{(got.Body as any).destroy?.();}
  assert.equal(size,i.bytes);assert.equal(contentHash(Buffer.concat(chunks)),i.sha256);return got.VersionId;
 }
 async function existing(i:Item){let version:string|undefined;
  if(i.kind==='zip'){
   operation='s3:GetObject HEAD '+i.key;let head;
   try{head=await s3(i).send(new HeadObjectCommand({Bucket:i.bucket,Key:i.key,ExpectedBucketOwner:account}));}
   catch(e:any){if(e?.$metadata?.httpStatusCode!==404||!['NotFound','NoSuchKey'].includes(e.name))throw e;}
   if(head){assert(!head.DeleteMarker&&head.VersionId);version=await verify(i,head.VersionId);}
  }else{
   operation='s3:ListBucket '+i.key;const list=await s3(i).send(new ListObjectsV2Command({Bucket:i.bucket,Prefix:i.key,MaxKeys:1000,ExpectedBucketOwner:account}));assert(!list.IsTruncated);
   if(list.Contents?.some(o=>o.Key===i.key)){version=await verify(i);await verify(i,version);}
  }
  if(!version)assert(!existsSync(join(receipts,i.name+'-intent.json')),'uncertain write intent: read-only reconciliation required');
  const prior=join(receipts,i.name+'-verified.json');if(existsSync(prior)){const p=read(prior);assert.equal(p.key,i.key);assert.equal(p.sha256,i.sha256);assert.equal(p.version_id,version,'published version changed/absent');}
  return version;
 }
 async function publish(i:Item,version?:string){
  if(!version){assert.equal(mode,'publish','object absent in verify-only mode');
   save(i.name+'-intent.json',{at:new Date().toISOString(),preflight,rights,bucket:i.bucket,key:i.key,sha256:i.sha256,bytes:i.bytes});operation='s3:PutObject '+i.key;
   const got=await s3(i).send(new PutObjectCommand({Bucket:i.bucket,Key:i.key,Body:i.body,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:i.kind==='zip'?'application/zip':'application/json',ChecksumSHA256:Buffer.from(i.sha256.slice(7),'hex').toString('base64')}));
   assert(got.VersionId&&got.VersionId!=='null');version=got.VersionId;
   save(i.name+'-ack.json',{at:new Date().toISOString(),key:i.key,version_id:version,sha256:i.sha256,bytes:i.bytes});
  }
  await verify(i,version);const result={name:i.name,kind:i.kind,stage:i.stage,file:i.file,bucket:i.bucket,key:i.key,version_id:version,sha256:i.sha256,bytes:i.bytes,verifiedByExactVersionRead:true};
  if(!existsSync(join(receipts,i.name+'-verified.json')))save(i.name+'-verified.json',result);
  console.log(JSON.stringify({name:i.name,verified:true,version_id:version}));return result;
 }
 try{
  for(const [client,b]of [[artifact,bucket],[assets,cdk]] as const){operation='s3:GetBucketVersioning '+b;assert.equal((await client.send(new GetBucketVersioningCommand({Bucket:b,ExpectedBucketOwner:account}))).Status,'Enabled');}
  const found=new Map<string,string|undefined>();for(const i of items)found.set(i.name,await existing(i));
  if(mode==='preflight'){save('objects-preflight-'+randomUUID()+'.json',{at:new Date().toISOString(),preflight,rights,objects:items.map(i=>({name:i.name,key:i.key,version:found.get(i.name)??null})),awsWrites:0});console.log('S3 preflight PASS; uploads0');return;}
  const verified=[];for(const i of items)verified.push(await publish(i,found.get(i.name)));
  const bound=bindRenewedLaunchPlanV2(oldPlan,prepared,verified.filter(i=>i.kind==='setting').map(i=>({key:i.key,version_id:i.version_id,sha256:i.sha256,bytes:i.bytes})));
  const body=Buffer.from(JSON.stringify(bound)),sha256=contentHash(body);const plan:Item={name:'launch-plan',kind:'plan',bucket,key:`scientific-v2/launch-plans/${manifest.campaign}/${sha256.slice(7)}.json`,sha256,bytes:body.length,body};
  // Redacted local bytes are a view only. Upload the exact validated in-memory
  // bytes with the account bound, and hash/read back those same bytes.
  if(!existsSync(join(receipts,'launch-plan.redacted.json')))save('launch-plan.redacted.json',bound);
  else assert.deepEqual(read(join(receipts,'launch-plan.redacted.json')),bound);
  verified.push(await publish(plan,await existing(plan)));
  save('complete-'+randomUUID()+'.json',{at:new Date().toISOString(),campaign:manifest.campaign,verified,overwrites:0,deployed:false,funded:false,invoked:false});
  console.log('Two ZIPs, seven settings and bound launch plan verified by exact S3 version; no deployment/runtime.');
 }finally{artifact.destroy();assets.destroy();}
}
main().catch((e:any)=>{const failure={at:new Date().toISOString(),operation,name:e.name,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;});
