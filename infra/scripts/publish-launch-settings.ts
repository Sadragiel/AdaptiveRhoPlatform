/** ONLY the seven approved frozen settings. Sequential, conditional, no retries.
 * Credentials remain in memory. Any AWS error stops the entire invocation. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {S3Client,GetBucketVersioningCommand,ListObjectsV2Command,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
const root=resolve(__dirname,'../..'),source=join(root,'artifacts/step14b/launch-settings-eefd3744-c383-4ae8-8dbc-40a53036f0a9');
const receipts=join(source,'publication');let operation='local',account='';
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const save=(name:string,value:unknown)=>writeFileSync(join(receipts,name),JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>'),{flag:'wx'});
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function main(){
 const [mode,a]=process.argv.slice(2);account=a;assert.match(account,/^[0-9]{12}$/);assert(['local','preflight','publish'].includes(mode));assert.equal(process.argv.length,4);
 const manifestBytes=readFileSync(join(source,'manifest.json'));assert.equal(hash(manifestBytes),'3edda9bc36d0ece297c9407e2033be82cd4a526fe77fad348dc5601d1be8e28c');
 const manifest=JSON.parse(manifestBytes.toString('utf8'));assert.equal(manifest.objects.length,7);
 const items=manifest.objects.map((o:any)=>{assert.match(o.file,/^(generation|evaluation|training|selection|reduction|execution-[01])\.json$/);const body=readFileSync(join(source,o.file));assert.equal(body.length,o.bytes);assert.equal('sha256:'+hash(body),o.sha256);return {...o,body};});
 assert.equal(items.reduce((n:number,o:any)=>n+o.bytes,0),2686);
 if(mode==='local'){console.log(JSON.stringify({localVerified:7,totalBytes:2686,awsCalls:0}));return;}
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process']);
 const s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
 const bucket=manifest.bucket.replace('<ACCOUNT_ID>',account),present=new Map<string,string>();
 async function verify(o:any,version?:string){operation=`s3:${version?'GetObjectVersion':'GetObject'} ${o.key}`;
  const r=await s3.send(new GetObjectCommand({Bucket:bucket,Key:o.key,VersionId:version,ExpectedBucketOwner:account}));
  assert(r.VersionId&&r.VersionId!=='null');if(version)assert.equal(r.VersionId,version);assert.equal(r.ContentLength,o.bytes);assert(r.Body);
  let length=0;const chunks:Buffer[]=[];try{for await(const chunk of r.Body as AsyncIterable<Uint8Array>){length+=chunk.length;assert(length<=o.bytes);chunks.push(Buffer.from(chunk));}}finally{(r.Body as any).destroy?.();}
  assert.equal(length,o.bytes);assert.equal('sha256:'+hash(Buffer.concat(chunks)),o.sha256);return r.VersionId;
 }
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  for(const o of items){operation=`s3:ListBucket prefix=${o.key}`;const listed=await s3.send(new ListObjectsV2Command({Bucket:bucket,Prefix:o.key,ExpectedBucketOwner:account,MaxKeys:1000}));assert(!listed.IsTruncated,'truncated exact-prefix inventory; reconcile');
   if(listed.Contents?.some(v=>v.Key===o.key)){const version=await verify(o);await verify(o,version);present.set(o.file,version);}
   else assert(!existsSync(join(receipts,o.file+'.intent.json')),'prior write intent with absent key; reconcile, never retry');
  }
  if(mode==='preflight'){console.log(JSON.stringify({preflight:'PASS',versioning:'Enabled',present:present.size,absent:7-present.size,uploads:0}));return;}
  mkdirSync(receipts,{recursive:true});const verified=[];
  for(const o of items){let version=present.get(o.file),created=false;
   if(!version){save(o.file+'.intent.json',{key:o.key,sha256:o.sha256,bytes:o.bytes});operation=`s3:PutObject ${o.key}`;
    const result=await s3.send(new PutObjectCommand({Bucket:bucket,Key:o.key,ExpectedBucketOwner:account,Body:o.body,ContentType:'application/json',IfNoneMatch:'*',ChecksumSHA256:Buffer.from(o.sha256.slice(7),'hex').toString('base64')}));
    assert(result.VersionId&&result.VersionId!=='null');version=result.VersionId;created=true;
    save(o.file+'.uploaded.json',{key:o.key,version_id:version,sha256:o.sha256,bytes:o.bytes});await verify(o,version);
   }
   const receipt={stage:o.stage,file:o.file,key:o.key,version_id:version,sha256:o.sha256,bytes:o.bytes,verifiedByExactVersionRead:true,createdThisInvocation:created};
   if(!existsSync(join(receipts,o.file+'.verified.json')))save(o.file+'.verified.json',receipt);
   verified.push(receipt);console.log(JSON.stringify({file:o.file,version_id:version,verified:true,created}));
  }
  save('complete-'+randomUUID()+'.json',{completedAt:new Date().toISOString(),bucket:manifest.bucket,manifestSha256:hash(manifestBytes),objects:verified,overwrites:0,runtimeStarted:false});
 }finally{s3.destroy();}
}
main().catch(e=>{const failure={operation,error:e?.stderr?.toString()||e.message,name:e.name,stopped:true};mkdirSync(receipts,{recursive:true});save('STOPPED-'+randomUUID()+'.json',failure);console.error(JSON.stringify(failure).replaceAll(account||'ACCOUNT_UNSET','<ACCOUNT_ID>'));process.exitCode=1;});
