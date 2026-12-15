/** Publish only the two frozen pilot images and seven frozen settings.
 *
 * Modes:
 *   local     - validate immutable local inputs; no credentials or AWS calls
 *   preflight - read-only reconciliation in dev AWS
 *   publish   - conditionally create absent immutable tags/keys and read back
 *
 * The command is deliberately restart-safe: an existing exact object/tag is
 * adopted read-only, while a differing object/tag or an uncertain prior write
 * stops the run. It never deploys, invokes, funds, deletes, or starts work.
 */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {
 closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {
 GetBucketVersioningCommand,GetObjectCommand,ListObjectsV2Command,PutObjectCommand,S3Client
} from '@aws-sdk/client-s3';

const root=resolve(__dirname,'../..');
const bundle=join(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const localImages=join(root,'artifacts/pre-pilot/pilot-release-384c31c5e2de4477b2e174478a229116/summary.json');
const out=join(root,'artifacts/pre-pilot/20260918-pilot-publication');
const expectedManifestHash='54e5530fab2b6a8590d77e5e4d087917a1d6d4fc263957944ff7767bfe309d8c';
const imageTags={
 python:'step14b-pilot-python-384c31c5e2de4477b2e174478a229116',
 execution:'step14b-pilot-execution-384c31c5e2de4477b2e174478a229116'
} as const;
let account='',operation='local';

const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account||'ACCOUNT_UNSET','<ACCOUNT_ID>');
function save(name:string,value:unknown){mkdirSync(out,{recursive:true});const path=join(out,name);const fd=openSync(path,'wx',0o600);try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function run(bin:string,args:string[],input?:string){operation=`${bin}:${args.slice(0,2).join(':')}`;return execFileSync(bin,args,{encoding:'utf8',input,windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['pipe','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});}
function aws(args:string[]){return JSON.parse(run('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager']));}

function ecrManifest(repository:string,digest:string){
 const response=aws(['ecr','batch-get-image','--repository-name',repository,'--image-ids',`imageDigest=${digest}`,'--accepted-media-types','application/vnd.oci.image.index.v1+json','application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json']);
 assert.equal(response.failures.length,0);assert.equal(response.images.length,1);const raw=response.images[0].imageManifest;assert.equal(`sha256:${sha(Buffer.from(raw))}`,digest);return {raw,manifest:JSON.parse(raw),mediaType:response.images[0].imageManifestMediaType};
}

function inspectPublishedImage(repository:string,indexDigest:string){
 const index=ecrManifest(repository,indexDigest);
 if(index.manifest.config){assert.match(index.manifest.config.digest,/^sha256:[a-f0-9]{64}$/);return {indexDigest,platformDigest:indexDigest,configDigest:index.manifest.config.digest,platformIsSingleArchitecture:true};}
 assert.equal(index.mediaType,'application/vnd.oci.image.index.v1+json');assert(Array.isArray(index.manifest.manifests));
 const platform=index.manifest.manifests.filter((item:any)=>item.platform?.os==='linux'&&item.platform?.architecture==='amd64');assert.equal(platform.length,1);
 const foreign=index.manifest.manifests.filter((item:any)=>item.platform?.os!=='linux'&&item.platform?.os!=='unknown');assert.equal(foreign.length,0);
 const child=ecrManifest(repository,platform[0].digest);assert.equal(child.mediaType,'application/vnd.oci.image.manifest.v1+json');assert.match(child.manifest.config?.digest,/^sha256:[a-f0-9]{64}$/);
 for(const attestation of index.manifest.manifests.filter((item:any)=>item.platform?.os==='unknown'))assert.equal(attestation.annotations?.['vnd.docker.reference.digest'],platform[0].digest);
 return {indexDigest,platformDigest:platform[0].digest,configDigest:child.manifest.config.digest,platformIsSingleArchitecture:true};
}

function inputs(){
 const manifestBytes=readFileSync(join(bundle,'manifest.json'));assert.equal(sha(manifestBytes),expectedManifestHash);
 const manifest=JSON.parse(manifestBytes.toString('utf8'));assert.equal(manifest.schema_version,'pilot-release-bundle.1');
 assert.equal(manifest.campaign,'v2-pilot-20260918-d');assert.equal(manifest.settings.length,7);
 assert.equal(manifest.published,false);assert.equal(manifest.deployed,false);assert.equal(manifest.launch_authorized,false);
 const settings=manifest.settings.map((item:any)=>{const body=readFileSync(join(bundle,item.file));assert.equal(body.length,item.bytes);assert.equal(`sha256:${sha(body)}`,item.sha256);return {...item,body};});
 assert.equal(new Set(settings.map((x:any)=>x.key)).size,7);
 const images=JSON.parse(readFileSync(localImages,'utf8'));assert.equal(images.schema_version,'pilot-local-images.1');
 assert.match(images.python_image,/^sha256:[a-f0-9]{64}$/);assert.match(images.execution_image,/^sha256:[a-f0-9]{64}$/);assert.notEqual(images.python_image,images.execution_image);
 return {manifest,manifestBytes,settings,images};
}

function inspectLocalImage(expectedId:string){
 // Docker Desktop 29 can transiently fail tag lookup immediately after a
 // daemon restart even while the content-addressed image is present. The
 // frozen image ID is the stronger identity and is also what publication tags.
 const image=JSON.parse(run('docker',['image','inspect',expectedId]))[0];assert.equal(image.Id,expectedId);assert.equal(image.Os,'linux');assert.equal(image.Architecture,'amd64');
 return {id:image.Id,os:image.Os,architecture:image.Architecture};
}

async function main(){
 const [mode,requestedAccount]=process.argv.slice(2);assert(['local','preflight','publish'].includes(mode));assert.equal(process.argv.length,mode==='local'?3:4);
 if(mode!=='local'){account=requestedAccount;assert.match(account,/^[0-9]{12}$/);}
 const frozen=inputs();
 const local={
  python:inspectLocalImage(frozen.images.python_image),
  execution:inspectLocalImage(frozen.images.execution_image)
 };
 if(mode==='local'){console.log(JSON.stringify({localVerified:true,settings:7,images:local,awsCalls:0}));return;}

 const identity=aws(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const repository='adaptive-rho-dev-workers',details=aws(['ecr','describe-repositories','--repository-names',repository]).repositories;
 assert.equal(details.length,1);assert.equal(details[0].imageTagMutability,'IMMUTABLE');assert.equal(details[0].imageScanningConfiguration.scanOnPush,true);
 const list=()=>aws(['ecr','list-images','--repository-name',repository]).imageIds as {imageTag?:string;imageDigest?:string}[];
 const existing=new Map<string,string>();for(const [kind,tag]of Object.entries(imageTags)){const found=list().filter(x=>x.imageTag===tag);assert(found.length<=1);if(found.length)existing.set(kind,found[0].imageDigest!);}

 const credentials=aws(['configure','export-credentials','--format','process']);
 const s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:credentials.AccessKeyId,secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken}});
 const bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`,present=new Map<string,string>();
 async function verifyObject(item:any,version?:string){operation=`s3:${version?'GetObjectVersion':'GetObject'} ${item.key}`;const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:item.key,VersionId:version,ExpectedBucketOwner:account}));assert(got.VersionId&&got.VersionId!=='null');if(version)assert.equal(got.VersionId,version);assert.equal(got.ContentLength,item.bytes);assert(got.Body);const chunks:Buffer[]=[];let length=0;try{for await(const chunk of got.Body as AsyncIterable<Uint8Array>){length+=chunk.length;assert(length<=item.bytes);chunks.push(Buffer.from(chunk));}}finally{(got.Body as any).destroy?.();}assert.equal(length,item.bytes);assert.equal(`sha256:${sha(Buffer.concat(chunks))}`,item.sha256);return got.VersionId;}
 try{
  operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
  for(const item of frozen.settings){operation=`s3:ListBucket ${item.key}`;const found=await s3.send(new ListObjectsV2Command({Bucket:bucket,Prefix:item.key,MaxKeys:10,ExpectedBucketOwner:account}));assert(!found.IsTruncated);if(found.Contents?.some(x=>x.Key===item.key)){const version=await verifyObject(item);await verifyObject(item,version);present.set(item.key,version);}}
  if(mode==='preflight'){console.log(JSON.stringify({preflight:'PASS',imagesPresent:existing.size,imagesAbsent:2-existing.size,settingsPresent:present.size,settingsAbsent:7-present.size,writes:0}));return;}

  const config=JSON.parse(readFileSync(join(homedir(),'.docker/config.json'),'utf8'));assert.equal(config.credsStore,'desktop','protected Docker credential store required');
  const registry=`${account}.dkr.ecr.us-east-1.amazonaws.com`;
  if(existing.size<2){let password=run('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1']);try{run('docker',['login','--username','AWS','--password-stdin',registry],password);}finally{password='';}}
  const imageReceipts:any[]=[];
  for(const kind of ['python','execution'] as const){const tag=imageTags[kind],expectedId=frozen.images[`${kind}_image`],target=`${registry}/${repository}:${tag}`;let digest=existing.get(kind),created=false;
   if(!digest){assert(!existsSync(join(out,`image-${kind}-intent.json`)),'uncertain prior image push; reconcile before retry');run('docker',['tag',expectedId,target]);save(`image-${kind}-intent.json`,{at:new Date().toISOString(),kind,tag,configDigest:expectedId});operation=`docker:push:${kind}`;await promisify(execFile)('docker',['push',target],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:16e6});save(`image-${kind}-ack.json`,{at:new Date().toISOString(),kind,tag});created=true;}
   const found=aws(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${tag}`]).imageDetails;assert.equal(found.length,1);const observedDigest=found[0].imageDigest;assert.equal(typeof observedDigest,'string');assert.match(observedDigest,/^sha256:[a-f0-9]{64}$/);digest=observedDigest;
   const verifiedDigest:string=observedDigest;assert.equal(verifiedDigest,expectedId,'published OCI index must equal frozen local content ID');const proof=inspectPublishedImage(repository,verifiedDigest);
   const receipt={kind,tag,digest:verifiedDigest,...proof,createdThisInvocation:created,verifiedByEcrReadback:true};save(`image-${kind}-verified-${randomUUID()}.json`,receipt);imageReceipts.push(receipt);
  }
  const settingReceipts:any[]=[];
  for(const item of frozen.settings){let version=present.get(item.key),created=false;if(!version){assert(!existsSync(join(out,`setting-${item.stage}-${item.file.replaceAll('/','-')}-intent.json`)),'uncertain prior settings write; reconcile before retry');save(`setting-${item.stage}-${item.file.replaceAll('/','-')}-intent.json`,{at:new Date().toISOString(),key:item.key,sha256:item.sha256,bytes:item.bytes});operation=`s3:PutObject ${item.key}`;const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:item.key,Body:item.body,ContentType:'application/json',ExpectedBucketOwner:account,IfNoneMatch:'*',ChecksumSHA256:Buffer.from(item.sha256.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');version=put.VersionId;created=true;save(`setting-${item.stage}-${randomUUID()}-ack.json`,{key:item.key,version_id:version});}await verifyObject(item,version);const receipt={stage:item.stage,key:item.key,version_id:version,sha256:item.sha256,bytes:item.bytes,createdThisInvocation:created,verifiedByExactVersionRead:true};save(`setting-${item.stage}-${randomUUID()}-verified.json`,receipt);settingReceipts.push(receipt);}
  save(`complete-${randomUUID()}.json`,{completedAt:new Date().toISOString(),campaign:frozen.manifest.campaign,manifestSha256:`sha256:${sha(frozen.manifestBytes)}`,images:imageReceipts,settings:settingReceipts,overwrites:0,deployed:false,invoked:false,funded:false});
  console.log(JSON.stringify({published:'PASS',images:imageReceipts.map(x=>({kind:x.kind,digest:x.digest})),settings:settingReceipts.length,overwrites:0}));
 }finally{s3.destroy();}
}

main().catch((error:any)=>{const failure={at:new Date().toISOString(),operation,error:error?.stderr?.toString()||error.message,name:error.name,stopped:true};try{save(`STOPPED-${randomUUID()}.json`,failure);}catch{}console.error(scrub(failure));process.exitCode=1;});
