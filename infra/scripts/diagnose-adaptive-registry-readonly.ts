/** Recover the exact registry object key from durable admission and immutable
 * upstream objects. The task token is hashed in memory and never persisted. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync,fsyncSync,openSync,readFileSync,writeSync} from 'node:fs';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {GetObjectCommand,HeadObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {GetExecutionHistoryCommand,SFNClient} from '@aws-sdk/client-sfn';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {bindAdaptiveLaunchCapsule} from '../lib/adaptive-launch-capsule.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {cacheAdaptiveUpstreamVersions} from '../lib/adaptive-scientific-lineage.js';
import {adaptiveScientificInputDigest,parseAdaptiveCompletionBinding} from '../lib/adaptive-scientific-completion.js';
import {parseAdaptiveRuntimePackage,tokenFreeAdaptiveWork} from '../lib/adaptive-runtime-registry.js';

const [account,campaign,version,capsuleFile,out,fixturePath,...extra]=process.argv.slice(2);
assert(/^\d{12}$/.test(account)&&/^v2-adaptive-e2e-\d{14}$/.test(campaign)&&/^[1-9]\d*$/.test(version));
assert(capsuleFile&&out&&!extra.length);
const hash=(raw:string)=>contentHash(Buffer.from(raw));
const region='us-east-1',table='adaptive-rho-dev-control-metadata',child=campaign.slice(3),pk='SCIENTIFIC_CAMPAIGN#'+campaign,ak='ADAPTIVE_CAMPAIGN#'+child;
const executionArn=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`;
const arn=`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-adaptive-launch:${version}`;
const capsule=bindAdaptiveLaunchCapsule(readFileSync(capsuleFile,'utf8'),{invokedFunctionArn:arn,functionVersion:version});
const acquisition={...process.env,AWS_MAX_ATTEMPTS:'1'};
const profile=['--profile','adaptive-rho-deploy','--region',region,'--no-cli-pager','--output','json'];
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,...profile],{env:acquisition,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}));
const certificate=cli(['sts','get-caller-identity']);assert.equal(certificate.Account,account);
assert.match(certificate.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],{env:acquisition,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}));
const options={region,maxAttempts:1,credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken},
 requestHandler:{connectionTimeout:3000,requestTimeout:15000}};
const ddbRaw=new DynamoDBClient(options),ddb=DynamoDBDocumentClient.from(ddbRaw),sfn=new SFNClient(options);
const s3=new S3Client({...options,maxAttempts:2}),signal=AbortSignal.timeout(240000);
const readRow=async(partition:string,sk:string)=>(await ddb.send(new GetCommand({TableName:table,Key:{pk:partition,sk},ConsistentRead:true}),{abortSignal:signal})).Item;
const terminal=cli(['stepfunctions','describe-execution','--execution-arn',executionArn,'--query','{status:status,stop:stopDate}']);
assert.equal(terminal.status,'FAILED');
assert.equal(capsule.envelope.parentWorkflowExecutionArn,executionArn);
const bucket=capsule.envelope.profile.runtime.bucket;

async function main(){
 const [bindingRow,session,admission,current,grant,registry,start,ack,history]=await Promise.all([
  readRow(pk,'ADAPTIVE_BINDING'),readRow(ak,'SESSION'),readRow(ak,'ADMISSION'),readRow(pk,'STATE'),readRow(ak,'GRANT'),
  readRow(pk,'RUNTIME_BINDING'),readRow(pk,'ADAPTIVE_CONTROLLER_START'),readRow(pk,'ADAPTIVE_CONTROLLER_START_ACK'),
  sfn.send(new GetExecutionHistoryCommand({executionArn,includeExecutionData:true,maxResults:1000}),{abortSignal:signal}),
 ]);
 assert(bindingRow&&session&&admission&&current&&grant);
 assert(!registry&&!start&&!ack&&!history.nextToken);
 assert.equal(session.revision,0);assert.equal(grant.funded,true);assert.equal(grant.adaptive_launch_enabled,false);
 for(const row of [bindingRow,session,admission,current])assert.equal(hash(row.canonical),row.digest);
 const binding=parseAdaptiveCompletionBinding(bindingRow.canonical);
 assert.equal(binding.adaptiveCampaign,child);assert.equal(binding.initialSessionHash,session.digest);
 const scheduled=history.events?.filter(event=>event.type==='TaskScheduled'&&
  event.taskScheduledEventDetails?.parameters?.includes(capsule.envelope.invokerArn))??[];
 assert.equal(scheduled.length,1);
 const launch=scheduled[0],event=JSON.parse(launch.taskScheduledEventDetails!.parameters!).Payload;
 assert(event&&launch.timestamp);assert.equal(event.executionArn,executionArn);
 const body=JSON.stringify(event.work);
 assert.equal(adaptiveScientificInputDigest(body),binding.inputDigest);
 assert(history.events?.some(event=>event.type==='TaskStateExited'&&event.stateExitedEventDetails?.name==='VerifySelection'));
 const prior=JSON.parse(current.canonical);
 assert.equal(prior.state.cancelled,true);prior.state.cancelled=false;
 assert.equal(current.revision,binding.parentRevision+1);
 const priorCanonical=JSON.stringify(prior);
 assert.equal(hash(priorCanonical),binding.parentDigest,'historical parent snapshot cannot be reconstructed exactly');
 const readOnly={send:async(command:GetCommand)=>{
  assert(command instanceof GetCommand,'diagnostic database is read only');
  if(command.input.Key?.pk===pk&&command.input.Key?.sk==='STATE')
   return {Item:{...current,revision:binding.parentRevision,canonical:priorCanonical,digest:binding.parentDigest}};
  return ddb.send(command,{abortSignal:signal});
 }} as DynamoDBDocumentClient;
 const now=Math.floor(launch.timestamp.getTime()/1000)+1;
 const store=new ScientificCampaignStoreV2(readOnly,table,()=>now);
 let exactReads=0;
 const objects:Record<string,string>={};
 const read=async(key:string,versionId:string)=>{
  exactReads++;assert(exactReads<=320);
  const response=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:versionId,ExpectedBucketOwner:account}),{abortSignal:signal});
  assert.equal(response.VersionId,versionId);assert(response.Body&&response.ContentLength!<=16*1048576);
  const bytes=Buffer.from(await response.Body.transformToByteArray());
  if(fixturePath)objects[JSON.stringify([key,versionId])]=bytes.toString('base64');
  return bytes;
 };
 const {envelope}=capsule,ports=cacheAdaptiveUpstreamVersions({campaign:store,completed:store.completed.bind(store),read},signal);
 const tokenFree=tokenFreeAdaptiveWork(body);
 assert(!Object.hasOwn(JSON.parse(tokenFree),'task_token'));
 let processorCalls=0;
 const initial=JSON.parse(session.canonical);
 const prepared=await prepareAdaptiveScientificCampaign(tokenFree,envelope.options,envelope.specification,ports,
  async request=>{processorCalls++;assert(['create','inspect'].includes(JSON.parse(request).Action));
   return JSON.stringify({State:initial,Replayed:false,NewReservation:null});},signal,()=>now);
 const admitted=JSON.parse(admission.canonical);
 assert.equal(admitted.preparationHash,hash(prepared.manifest));
 assert.equal(admitted.bindingHash,bindingRow.digest);
 const packageRaw=JSON.stringify({schemaVersion:'14B.adaptive-runtime-package.1',prepared,bindingRaw:bindingRow.canonical,
  work:tokenFree,options:envelope.options,completionFunctionArn:envelope.completionFunctionArn});
 parseAdaptiveRuntimePackage(packageRaw);
 const packageHash=hash(packageRaw),key=`adaptive/${child}/configuration/${packageHash.slice(7)}.json`;
 let object;
 try{
  const head=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:key,ExpectedBucketOwner:account}),{abortSignal:signal});
  assert(head.VersionId&&head.VersionId!=='null');
  assert.equal(head.ContentLength,Buffer.byteLength(packageRaw));
  assert.equal(head.ServerSideEncryption,'AES256');
  const bytes=await read(key,head.VersionId);
  assert.equal(contentHash(bytes),packageHash);
  object={status:'EXACT_PUBLISHED',versionId:head.VersionId,bytes:bytes.byteLength};
 }catch(error:any){
  const status=error?.$metadata?.httpStatusCode;
  if(![403,404].includes(status))throw error;
  object={status:status===403?'S3_HEAD_UNDETERMINED':'ABSENT',httpStatus:status};
 }
 let fixture;
 if(fixturePath){
  const refs=JSON.parse(tokenFree).dependencies;
  const images=Object.fromEntries(refs.map((ref:any)=>{
   const bytes=Buffer.from(objects[JSON.stringify([ref.key,ref.version_id])],'base64');
   assert.equal(contentHash(bytes),ref.sha256);
   return [ref.stage,JSON.parse(bytes.toString('utf8')).image_digest];
  }));
  const raw=JSON.stringify({schemaVersion:'LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1',cloud:false,parentStoreSimulated:true,
   campaign,configurationHash:binding.configurationHash,images,refs,objects});
  const fixtureFd=openSync(fixturePath,'wx',0o600);
  try{writeSync(fixtureFd,raw);fsyncSync(fixtureFd);}finally{closeSync(fixtureFd);}
  fixture={path:fixturePath,sha256:hash(raw)};
 }
 const evidence={campaign,asOf:new Date().toISOString(),terminal,bindingHash:bindingRow.digest,
  admissionHash:admission.digest,preparationHash:admitted.preparationHash,packageHash,key,object,exactReads,processorCalls,
  packageBytes:Buffer.byteLength(packageRaw),fixture,registryAbsent:true,startAbsent:true,ackAbsent:true,callbackMaterialPersisted:false,awsWrites:0};
 const data=JSON.stringify(evidence,null,2)+'\n',fd=openSync(out,'wx',0o600);
 try{writeSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({...evidence,evidenceHash:hash(data)}));
}
void main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{ddbRaw.destroy();sfn.destroy();s3.destroy();});
