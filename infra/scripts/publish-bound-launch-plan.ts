/** Only the approved immutable plan; real account and credentials stay in memory. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,ListObjectsV2Command,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
const source=resolve(__dirname,'../../artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3');
const receipts=join(source,'publication');let account='',operation='local';
const sha256='1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d';
function save(name:string,v:unknown){writeFileSync(join(receipts,name),JSON.stringify(v,null,2).replaceAll(account||'ACCOUNT_UNSET','<ACCOUNT_ID>'),{flag:'wx'});}
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function main(){
 const [mode,a]=process.argv.slice(2);account=a;assert.equal(process.argv.length,4);assert.match(account,/^[0-9]{12}$/);assert(['local','preflight','publish'].includes(mode));
 const body=Buffer.from(readFileSync(join(source,'launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
 assert.equal(body.length,4571);assert.equal(contentHash(body),'sha256:'+sha256);const plan=parseLaunchPlanV2(body);assert.equal(plan.account,account);
 const key=`scientific-v2/launch-plans/${plan.campaignId}/${sha256}.json`,bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`;
 if(mode==='local'){console.log(JSON.stringify({local:'PASS',bytes:body.length,sha256,awsCalls:0}));return;}
 const identity=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process']);
 const s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
 async function verify(version?:string){operation='s3:'+(version?'GetObjectVersion':'GetObject');const r=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:version,ExpectedBucketOwner:account}));
  assert(r.VersionId&&r.VersionId!=='null');if(version)assert.equal(r.VersionId,version);assert(r.Body);assert.equal(r.ContentLength,body.length);
  const chunks:Buffer[]=[];let length=0;try{for await(const chunk of r.Body as AsyncIterable<Uint8Array>){length+=chunk.length;assert(length<=body.length);chunks.push(Buffer.from(chunk));}}finally{(r.Body as any).destroy?.();}
  assert.equal(length,body.length);assert.equal(contentHash(Buffer.concat(chunks)),'sha256:'+sha256);return r.VersionId;
 }
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  operation='s3:ListBucket';const listing=await s3.send(new ListObjectsV2Command({Bucket:bucket,Prefix:key,MaxKeys:1000,ExpectedBucketOwner:account}));assert(!listing.IsTruncated);
  const present=listing.Contents?.some(o=>o.Key===key)??false;let version:string|undefined;
  if(present){version=await verify();await verify(version);}else assert(!existsSync(join(receipts,'intent.json')),'prior uncertain write; reconcile before any retry');
  if(mode==='preflight'){console.log(JSON.stringify({preflight:'PASS',present,versioning:'Enabled',uploaded:false}));return;}
  mkdirSync(receipts,{recursive:true});let created=false;
  if(!version){save('intent.json',{key,sha256,bytes:body.length});operation='s3:PutObject';
   const result=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,ExpectedBucketOwner:account,Body:body,ContentType:'application/json',IfNoneMatch:'*',ChecksumSHA256:Buffer.from(sha256,'hex').toString('base64')}));
   assert(result.VersionId&&result.VersionId!=='null');version=result.VersionId;created=true;save('uploaded.json',{key,version_id:version,sha256,bytes:body.length});await verify(version);
  }
  const receipt={completedAt:new Date().toISOString(),bucket,key,version_id:version,sha256,bytes:body.length,verifiedByExactVersionRead:true,createdThisInvocation:created,overwrites:0,runtimeInvoked:false};
  save('verified-'+randomUUID()+'.json',receipt);console.log(JSON.stringify({...receipt,bucket:bucket.replaceAll(account,'<ACCOUNT_ID>')}));
 }finally{s3.destroy();}
}
main().catch(e=>{const failure={operation,name:e.name,error:e?.stderr?.toString()||e.message,stopped:true};mkdirSync(receipts,{recursive:true});save('STOPPED-'+randomUUID()+'.json',failure);console.error(JSON.stringify(failure).replaceAll(account||'ACCOUNT_UNSET','<ACCOUNT_ID>'));process.exitCode=1;});
