/** Exact user-approved two-object publication; no deployment/runtime operations. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,HeadObjectCommand,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observation-publication-20260915');
const items=[
 {kind:'observer',folder:'observer-package-9e0c19c43f004313b4e29fad334359ef',sha256:'6b8eadcd27808f5be64df35770695a7484014259143e4e4b686e0d44e942b8e6',bytes:372193},
 {kind:'dispatcher',folder:'dispatcher-package-b0d6a4cbe9f94459afba1bf261026e1b',sha256:'47ab2de7b3b2cb3e71b8bf6a7d37808ae808d8ead4fb99214702f09cee762ecc',bytes:277902}
];
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const save=(name:string,data:unknown)=>writeFileSync(join(dir,name),JSON.stringify(data,null,2),{flag:'wx'});
let operation='local validation';
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function main(){
 const [mode,account]=process.argv.slice(2);assert.equal(process.argv.length,4);assert.ok(['preflight','publish'].includes(mode));assert.match(account,/^[0-9]{12}$/);
 const packages=items.map(i=>{const body=readFileSync(join(root,'artifacts/step14b',i.folder,'build-1',i.kind+'.zip'));assert.equal(body.length,i.bytes);assert.equal(hash(body),i.sha256);return {...i,body,key:`scientific-v2/${i.kind}/${i.sha256}.zip`};});
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','step14b-observation-zips','--duration-seconds','900']).Credentials;
 const s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
 const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  // Preflight BOTH keys before any upload. 403 is not treated as absence.
  for(const p of packages){operation=`s3:HeadObject ${p.key}`;
   try{await s3.send(new HeadObjectCommand({Bucket:bucket,Key:p.key,ExpectedBucketOwner:account}));throw Error('Object already exists; reconcile, do not overwrite');}
   catch(e:any){if(e?.$metadata?.httpStatusCode!==404||!['NotFound','NoSuchKey'].includes(e?.name))throw e;}
  }
  if(mode==='preflight'){console.log(JSON.stringify({preflight:'passed',localHashesMatch:true,versioning:'Enabled',bothKeysAbsent:true,uploaded:false}));return;}
  mkdirSync(dir,{recursive:true});for(const p of packages)assert.ok(!existsSync(join(dir,p.kind+'-intent.json')),'existing intent: reconcile before retry');
  for(const p of packages){const checksum=Buffer.from(p.sha256,'hex').toString('base64');
   save(p.kind+'-intent.json',{key:p.key,sha256:p.sha256,bytes:p.bytes});operation=`s3:PutObject ${p.key}`;
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:p.key,Body:p.body,ExpectedBucketOwner:account,IfNoneMatch:'*',ChecksumSHA256:checksum,ContentType:'application/zip'}));
   assert.ok(put.VersionId&&put.VersionId!=='null');save(p.kind+'-uploaded.json',{key:p.key,version_id:put.VersionId,sha256:p.sha256,bytes:p.bytes});
   operation=`s3:GetObjectVersion ${p.key}`;
   const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:p.key,VersionId:put.VersionId,ExpectedBucketOwner:account}));
   assert.equal(get.VersionId,put.VersionId);assert.equal(get.ContentLength,p.bytes);const bytes=await get.Body!.transformToByteArray();assert.equal(bytes.length,p.bytes);assert.equal(hash(bytes),p.sha256);
   const receipt={kind:p.kind,key:p.key,version_id:put.VersionId,sha256:p.sha256,checksum_sha256_base64:checksum,bytes:p.bytes,verifiedByVersionRead:true,uploaded:true};save(p.kind+'-verified.json',receipt);console.log(JSON.stringify(receipt));
  }
 }finally{s3.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({operation,error:e?.stderr?.toString()||e?.message,name:e?.name,stopped:true}));process.exitCode=1;});
