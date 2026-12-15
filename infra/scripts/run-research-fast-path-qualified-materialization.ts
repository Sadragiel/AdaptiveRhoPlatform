/** Durable JIT publication of the seven qualified settings and their launch
 * plan. The derived executable packet may differ from the approved packet only
 * by AWS-assigned S3 VersionIds and artifacts deterministically derived from
 * those receipts. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,readdirSync,writeFileSync,writeSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {GetObjectCommand,ListObjectVersionsCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {encodeResearchFastPathCampaignContext} from '../lib/research-fast-path-campaign-context.js';
import {qualifyCampaignBindings} from '../lib/research-fast-path-local-qualification.js';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';

const [operation,packetRelative,...extra]=process.argv.slice(2);
assert(['publish','reconcile'].includes(operation));
assert(extra.length===0||operation==='reconcile'&&extra.length===2);
const [recoveryName,recoveryVersion]=extra;
if(recoveryName!==undefined){
 assert.match(recoveryName,/^(?:setting-[0-6]-(?:generation|evaluation|training|selection|execution|reduction)|launch-plan)$/);
 assert(recoveryVersion&&recoveryVersion!=='null'&&recoveryVersion.length<=1024&&!/[\s\p{Cc}]/u.test(recoveryVersion),'exact S3 VersionId required');
}
assert(packetRelative&&!packetRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(packetRelative));
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;};
const packetBytes=readFileSync(within(packetRelative)),approvedSha=contentHash(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,approvedSha);
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account);
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const json=(p:string)=>JSON.parse(readFileSync(within(p),'utf8').replaceAll('<ACCOUNT_ID>',packet.context.account));
const artifact=(r:{path:string;sha256:string})=>{const b=readFileSync(within(r.path));assert.equal(sha(b),r.sha256);return JSON.parse(b.toString('utf8').replaceAll('<ACCOUNT_ID>',packet.context.account));};
const base=resolve(root,'artifacts/research-fast-path/20261009-simplified-path'),out=join(base,`qualified-e2e-${packet.context.campaignId}`,'materialization');mkdirSync(out,{recursive:true});
const writeOnce=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path),`record already exists: ${name}`);const fd=openSync(path,'wx',0o600);try{writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}return contentHash(readFileSync(path));};
const loadOut=(name:string)=>JSON.parse(readFileSync(join(out,name),'utf8'));
if(recoveryName!==undefined){
 const intent=`${recoveryName}.intent.json`;
 assert(existsSync(join(out,intent))&&loadOut(intent).sourcePacketSha256===approvedSha,'no intent for the supplied S3 version');
}

const sourceDir=dirname(within(packet.artifacts.launchPlan.path)),files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const sourceSettings=files.map(file=>({stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,body:readFileSync(join(sourceDir,'settings',file))})) as any;
const approvedLaunchPlan=artifact(packet.artifacts.launchPlan),prepared={configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,settings:packet.context.settings.map((q,i)=>({...q,file:sourceSettings[i].file,body:sourceSettings[i].body}))};
assert.equal(approvedLaunchPlan.campaignId,packet.context.campaignId);assert.equal(approvedLaunchPlan.configurationHash,packet.context.configurationHash);
for(let i=0;i<7;i++){const q=packet.context.settings[i],p=prepared.settings[i];assert.equal(sourceSettings[i].stage,q.stage);assert.equal(sha(Buffer.from(p.body)),q.sha256);assert.equal(Buffer.from(p.body).length,q.bytes);}

const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],{encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:30000}}),bucket=`adaptive-rho-dev-artifacts-${packet.context.account}-us-east-1`;
async function body(command:GetObjectCommand){const got=await s3.send(command);assert(got.Body);if(command.input.VersionId!==undefined)assert.equal(got.VersionId,command.input.VersionId);return Buffer.from(await got.Body.transformToByteArray());}
async function exactVersion(key:string,expected:Buffer){const listed=await s3.send(new ListObjectVersionsCommand({Bucket:bucket,Prefix:key,ExpectedBucketOwner:packet.context.account}));const versions=(listed.Versions??[]).filter(v=>v.Key===key&&v.VersionId);assert.equal(versions.length,1,`expected exactly one immutable version for ${key}`);const bytes=await body(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:versions[0].VersionId!,ExpectedBucketOwner:packet.context.account}));assert.deepEqual(bytes,expected);return versions[0].VersionId!;}
async function publish(name:string,key:string,bytes:Buffer){const digest=sha(bytes),baseIntent=`${name}.intent.json`,baseAck=`${name}.ack.json`,notApplied=`${name}.not-applied.json`,retry=existsSync(join(out,notApplied)),intent=retry?`${name}.attempt-2.intent.json`:baseIntent,ack=retry?`${name}.attempt-2.ack.json`:baseAck;
  if(existsSync(join(out,ack))){const a=loadOut(ack);assert.equal(a.key,key);assert.equal(a.sha256,digest);if(name===recoveryName)assert.equal(a.versionId,recoveryVersion);assert.equal(sha(await body(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:a.versionId,ExpectedBucketOwner:packet.context.account}))),digest);return a;}
  if(!retry&&existsSync(join(out,baseIntent))&&operation==='reconcile'){
    const unknownName=`${name}.unknown.json`;const message=existsSync(join(out,unknownName))?String(loadOut(unknownName).error??''):'';
    if(message.includes('AccessDenied')&&message.includes('no identity-based policy allows')){writeOnce(notApplied,{schemaVersion:'research-fast-path.qualified-object-not-applied.1',sourcePacketSha256:approvedSha,key,reason:'EXPLICIT_IDENTITY_POLICY_ACCESS_DENIED',errorEvidence:unknownName,at:new Date().toISOString()});return{notApplied:true,key,sha256:digest,bytes:bytes.length};}
  }
  const accepted=intent.replace('.intent.json','.accepted.json');
  if(existsSync(join(out,intent))){
   assert.equal(operation,'reconcile',`pending ${name}; use read-only reconciliation`);
   const receipt=existsSync(join(out,accepted))?loadOut(accepted):undefined;
   if(receipt){assert.equal(receipt.sourcePacketSha256,approvedSha);assert.equal(receipt.key,key);assert.equal(receipt.sha256,digest);}
   if(receipt&&name===recoveryName)assert.equal(receipt.versionId,recoveryVersion);
   const pinnedVersion=receipt?.versionId??(name===recoveryName?recoveryVersion:undefined);
   const versionId=pinnedVersion??await exactVersion(key,bytes);
   if(pinnedVersion)assert.deepEqual(await body(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:versionId,ExpectedBucketOwner:packet.context.account})),bytes);
   writeOnce(ack,{schemaVersion:'research-fast-path.qualified-object.1',sourcePacketSha256:approvedSha,key,versionId,sha256:digest,bytes:bytes.length,reconciled:true,at:new Date().toISOString()});return loadOut(ack);
  }
  if(operation==='reconcile')return {unattempted:true,key};
  writeOnce(intent,{schemaVersion:'research-fast-path.qualified-object-intent.1',sourcePacketSha256:approvedSha,bucket,key,sha256:digest,bytes:bytes.length,ifNoneMatch:'*',at:new Date().toISOString()});
  let put;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:packet.context.account,ContentType:'application/json',ChecksumSHA256:Buffer.from(digest.slice(7),'hex').toString('base64')}));}catch(error){writeOnce(`${name}.unknown.json`,{sourcePacketSha256:approvedSha,error:String(error),at:new Date().toISOString()});throw error;}
  assert(put.VersionId&&put.VersionId!=='null');
  writeOnce(accepted,{sourcePacketSha256:approvedSha,key,sha256:digest,versionId:put.VersionId,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});
  const actual=await body(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:packet.context.account}));assert.deepEqual(actual,bytes);assert.equal(sha(actual),digest);writeOnce(ack,{schemaVersion:'research-fast-path.qualified-object.1',sourcePacketSha256:approvedSha,key,versionId:put.VersionId,sha256:digest,bytes:bytes.length,reconciled:false,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});return loadOut(ack);
}

async function main(){try{
  const receipts=[] as any[];for(let i=0;i<7;i++){const p=prepared.settings[i],a=await publish(`setting-${i}-${p.stage}`,p.key,Buffer.from(p.body));if(a.notApplied||a.unattempted){console.log(JSON.stringify({status:a.notApplied?'PASS_NOT_APPLIED':'PASS_RECONCILED_PREFIX',object:a.key,verified:receipts.length,awsWrites:0},null,2));return;}receipts.push({key:a.key,version_id:a.versionId,sha256:a.sha256,bytes:a.bytes});}
  const launchPlan=structuredClone(approvedLaunchPlan);const launchSettings=Object.values(launchPlan.stages).flatMap((stage:any)=>stage.settings);assert.equal(launchSettings.length,7);
  for(let i=0;i<7;i++){const current=launchSettings[i],receipt=receipts[i];assert.equal(current.key,receipt.key);assert.equal(current.sha256,receipt.sha256);assert.equal(current.bytes,receipt.bytes);assert.equal(current.version_id,`LOCAL_QUALIFICATION_SETTING_${i}`);current.version_id=receipt.version_id;}
  const launchBytes=Buffer.from(JSON.stringify(launchPlan)),launchHash=sha(launchBytes),launchKey=`scientific-v2/launch-plans/${packet.context.campaignId}/${launchHash.slice(7)}.json`,launchAck=await publish('launch-plan',launchKey,launchBytes);
  if(launchAck.notApplied||launchAck.unattempted){console.log(JSON.stringify({status:launchAck.notApplied?'PASS_NOT_APPLIED':'PASS_RECONCILED_PREFIX',object:launchAck.key,verified:receipts.length,awsWrites:0},null,2));return;}
  const planReceipt={key:launchKey,version:launchAck.versionId,sha256:launchHash,bytes:launchBytes.length};
  const sourceRouting=artifact(packet.sourceReceipt.routing),targetRouting=artifact(packet.artifacts.routing),nextProfile={...structuredClone(sourceRouting.profile),campaignId:packet.context.campaignId,configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,validator:{functionArn:packet.context.runtime.lambdaVersions.validator,codeHash:packet.context.runtime.validatorImage.digest},completion:{finalizerArn:packet.context.runtime.lambdaVersions.finalizer,companionVersionArn:packet.context.runtime.workflowVersions.companion},plan:planReceipt};
  // Materialize the service boundary just in time. Local qualification uses a
  // deterministic placeholder and must never turn a delayed approval or power
  // outage into a stale (or months-long) production window.
  const now=Math.floor(Date.now()/1000),deadline=now+packet.context.timing.maximumServiceWindowSeconds,
   rateExpiry=deadline+3600,rateId=targetRouting.binding.launch.rateId;
  const routing=planResearchFastPathRouting(sourceRouting.profile,sourceRouting.binding,nextProfile,{controller:packet.context.runtime.lambdaVersions.controller,observer:packet.context.runtime.lambdaVersions.observer,dispatcher:packet.context.runtime.lambdaVersions.dispatcher,observerWorkflow:packet.context.runtime.workflowVersions.observer,launchWorkflow:packet.context.runtime.workflowVersions.launch},{now,deadline,rateExpiry,rateId},true);
  const matrix=artifact(packet.artifacts.iamMatrix),upstream=scientificUpstreamPoliciesV2(routing.profile,routing.binding,launchPlan);matrix.dispatcher=upstream.dispatcher;matrix.observer=upstream.observer;matrix.observerWorkflow=upstream.observerWorkflow;matrix.launchWorkflow=upstream.launchWorkflow;matrix.controllerA=upstream.controllerParts[0];matrix.controllerB=upstream.controllerParts[1];
  // Managed-policy documents were already fully qualified, approved and
  // installed before materialization. They do not depend on AWS-assigned S3
  // VersionIds or on the JIT deadline, so preserve their exact packet bytes.
  // Rebuilding them from a historical hard-coded baseline can only introduce
  // campaign drift after a later successful IAM renewal.
  for(const key of ['operator','renewalReadOnly','renewalPublication','adaptiveBaselineReadOnly'])
    assert.deepEqual(matrix[key],artifact(packet.artifacts.iamMatrix)[key],`managed policy changed during JIT materialization: ${key}`);
  const context={...structuredClone(packet.context),settings:prepared.settings.map((p,i)=>({stage:p.stage,key:p.key,versionId:receipts[i].version_id,sha256:p.sha256,bytes:p.bytes})),launchPlan:{key:planReceipt.key,versionId:planReceipt.version,sha256:planReceipt.sha256,bytes:planReceipt.bytes},routing:{profileHash:contentHash(Buffer.from(JSON.stringify(routing.profile))),bindingHash:contentHash(Buffer.from(JSON.stringify(routing.binding)))}};const encoded=encodeResearchFastPathCampaignContext(context);
  const derivedDir=join(out,'derived');mkdirSync(derivedDir,{recursive:true});const saveDerived=(name:string,value:unknown)=>{const p=join(derivedDir,name),b=Buffer.from(JSON.stringify(value,null,2)+'\n');if(existsSync(p))assert.deepEqual(readFileSync(p),b);else writeFileSync(p,b,{flag:'wx'});return{path:p.slice(root.length+1).replaceAll('\\','/'),sha256:sha(b)};};
  const launchRef=saveDerived('launch-plan.json',launchPlan),routingRef=saveDerived('routing.json',routing),iamRef=saveDerived('iam-identity-matrix.json',matrix),contextRef=saveDerived('campaign-context.json',encoded.context);
  qualifyCampaignBindings({context:encoded.context,launchPlan,validatorScope:artifact(packet.artifacts.validatorScope),validatorImageManifest:artifact(packet.artifacts.validatorImageManifest),routingProfile:routing.profile,routingBinding:routing.binding,workflowInput:packet.workflowInput,iamDocuments:matrix});
  const derived={...structuredClone(packet),context:encoded.context,contextSha256:encoded.sha256,artifacts:{...packet.artifacts,launchPlan:launchRef,routing:routingRef,iamMatrix:iamRef}};const derivedRef=saveDerived('packet.json',derived);const receipt={schemaVersion:'research-fast-path.qualified-materialization.1',sourcePacketSha256:approvedSha,derivedPacket:derivedRef,context:contextRef,settings:receipts,launchPlan:planReceipt,awsWrites:8,at:new Date().toISOString()};if(existsSync(join(out,'completion.json')))assert.deepEqual(loadOut('completion.json'),receipt);else writeOnce('completion.json',receipt);console.log(JSON.stringify({status:'PASS',sourcePacketSha256:approvedSha,derivedPacket:derivedRef,launchPlan:planReceipt,awsWrites:operation==='publish'?8:0},null,2));
 }finally{s3.destroy();}}
main().catch(error=>{console.error(error);process.exitCode=1;});
