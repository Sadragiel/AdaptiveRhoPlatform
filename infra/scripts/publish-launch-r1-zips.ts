/** Group R1: ONLY the two user-approved frozen ZIPs; no deploy/IAM/runtime. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {createHash} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,HeadObjectCommand,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/launch-r1-publication-20260915');
const items=[
 {kind:'controller',folder:'controller-package-f40aeab15039434eb24e952e307b9b4e',sha256:'e7f3213fda01cd4ed9dc8f117bd13ef12774a2f837d3607629cf43ce00b58d37',bytes:361918},
 {kind:'launching-dispatcher',folder:'launching-dispatcher-package-98e72e40fd7a41f49372154e920920b8',sha256:'4b6aed7b253269cff1448e6a6363cb9885e6ef1fd87f22aa4e848da48bef3d4c',bytes:279654}
];
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const save=(name:string,data:unknown)=>writeFileSync(join(dir,name),JSON.stringify(data,null,2),{flag:'wx'});
let operation='local validation';
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function main(){
 const [mode,account]=process.argv.slice(2);assert.equal(process.argv.length,4);assert.ok(['preflight','publish'].includes(mode));assert.match(account,/^[0-9]{12}$/);
 const packages=items.map(i=>{const folder=join(root,'artifacts/step14b',i.folder),manifest=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
  assert.equal(manifest.kind,i.kind);assert.equal(manifest.repeatedBuildsMatch,true);
  const body=readFileSync(join(folder,'build-1',i.kind+'.zip')),second=readFileSync(join(folder,'build-2',i.kind+'.zip'));
  assert.equal(body.length,i.bytes);assert.equal(hash(body),i.sha256);assert.equal(hash(second),i.sha256);
  return {...i,body,key:`scientific-v2/${i.kind}/${i.sha256}.zip`};});
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','step14b-launch-r1-zips','--duration-seconds','900']).Credentials;
 const s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
 const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,present=new Map<string,string>();
 async function verify(p:typeof packages[number],version:string){
  assert.ok(version&&version!=='null');operation=`s3:GetObjectVersion ${p.key}`;
  const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:p.key,VersionId:version,ExpectedBucketOwner:account}));
  assert.equal(get.VersionId,version);assert.equal(get.ContentLength,p.bytes);assert(get.Body);
  const chunks:Buffer[]=[];let size=0;try{for await(const chunk of get.Body as AsyncIterable<Uint8Array>){size+=chunk.length;assert(size<=p.bytes);chunks.push(Buffer.from(chunk));}}finally{(get.Body as any).destroy?.();}
  assert.equal(size,p.bytes);assert.equal(hash(Buffer.concat(chunks)),p.sha256);
 }
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  for(const p of packages){operation=`s3:GetObject (HeadObject) ${p.key}`;let head;
   try{head=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:p.key,ExpectedBucketOwner:account}));}
   catch(e:any){if(e?.$metadata?.httpStatusCode!==404||!['NotFound','NoSuchKey'].includes(e?.name))throw e;}
   if(head){assert.ok(!head.DeleteMarker&&head.VersionId);await verify(p,head.VersionId);present.set(p.kind,head.VersionId);}
   else assert(!existsSync(join(dir,p.kind+'-intent.json')),'uncertain existing intent with absent object: reconcile; do not retry');
  }
  if(mode==='preflight'){console.log(JSON.stringify({preflight:'passed',localHashesMatch:true,versioning:'Enabled',alreadyVerified:[...present.keys()],absent:packages.filter(p=>!present.has(p.kind)).map(p=>p.kind),uploaded:false}));return;}
  mkdirSync(dir,{recursive:true});
  for(const p of packages){const checksum=Buffer.from(p.sha256,'hex').toString('base64');let version=present.get(p.kind),created=false;
   if(!version){save(p.kind+'-intent.json',{key:p.key,sha256:p.sha256,bytes:p.bytes});operation=`s3:PutObject ${p.key}`;
    const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:p.key,Body:p.body,ExpectedBucketOwner:account,IfNoneMatch:'*',ChecksumSHA256:checksum,ContentType:'application/zip'}));
    assert.ok(put.VersionId&&put.VersionId!=='null');version=put.VersionId;created=true;save(p.kind+'-uploaded.json',{key:p.key,version_id:version,sha256:p.sha256,bytes:p.bytes});await verify(p,version);
   }
   const receipt={kind:p.kind,key:p.key,version_id:version,sha256:p.sha256,checksum_sha256_base64:checksum,bytes:p.bytes,verifiedByVersionRead:true,uploaded:true,createdThisInvocation:created};
   const file=p.kind+'-verified.json';if(!existsSync(join(dir,file)))save(file,receipt);console.log(JSON.stringify(receipt));
  }
 }finally{s3.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({operation,error:e?.stderr?.toString()||e?.message,name:e?.name,stopped:true}));process.exitCode=1;});
