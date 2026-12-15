/** Exact-version, read-only capture of accepted pilot upstream artifacts.
 * The output uses a synthetic parent snapshot and contains no callback token,
 * credentials, mutable AWS row or execution input. It is consumed offline by
 * verify-adaptive-lineage-local.ts and verify-adaptive-preparation-local.ts. */
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,relative,resolve} from 'node:path';
import {GetObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {GetExecutionHistoryCommand,SFNClient} from '@aws-sdk/client-sfn';
import {contentHash} from '../lib/cloud-worker-contract.js';

const root=resolve(__dirname,'../..'),region='us-east-1',account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',
 campaign=process.argv[2]??'',configurationHash=process.argv[3]??'';
assert.match(account,/^[0-9]{12}$/);assert.match(campaign,/^v2-adaptive-e2e-[0-9]{14}$/);assert.match(configurationHash,/^sha256:[a-f0-9]{64}$/);
assert.equal(process.argv.length,4);
const executionArn=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`,
 bucket=`adaptive-rho-dev-artifacts-${account}-${region}`,config={region,maxAttempts:2},s3=new S3Client(config),sfn=new SFNClient(config);
let calls=0;
async function get(key:string,version:string){
 assert(version&&version!=='null');calls++;assert(calls<=800);
 const response=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:version}));
 assert.equal(response.VersionId,version);const bytes=Buffer.from(await response.Body!.transformToByteArray());return bytes;
}
async function main(){
 const history=await sfn.send(new GetExecutionHistoryCommand({executionArn,includeExecutionData:true,maxResults:1000}));assert(!history.nextToken);
 const scheduled=history.events?.find(e=>e.type==='TaskScheduled'&&e.taskScheduledEventDetails?.resource==='invoke.waitForTaskToken'&&
  e.taskScheduledEventDetails.parameters?.includes('adaptive-launch'))?.taskScheduledEventDetails;
 assert(scheduled?.parameters);const parameters=JSON.parse(scheduled.parameters),work=parameters.Payload.work;
 assert.equal(work.experiment_id,campaign);assert.equal(work.configuration_hash,configurationHash);assert.equal(work.task_class,'execution');
 assert(Array.isArray(work.dependencies)&&work.dependencies.length===4);
 const refs=work.dependencies,objects:Record<string,string>={},images:Record<string,string>={},verdicts:any[]=[];
 for(const ref of refs){
  assert(['generation','evaluation','training','selection'].includes(ref.stage));assert.equal(ref.experiment_id,campaign);assert.equal(ref.configuration_hash,configurationHash);
  const manifest=await get(ref.key,ref.version_id);assert.equal(contentHash(manifest),ref.sha256);objects[JSON.stringify([ref.key,ref.version_id])]=manifest.toString('base64');
  const doc=JSON.parse(manifest.toString());assert.equal(doc.stage,ref.stage);assert.equal(doc.experiment_id,campaign);assert.equal(doc.configuration_hash,configurationHash);
  images[ref.stage]=doc.image_digest;let bytes=manifest.length;
  for(let offset=0;offset<doc.files.length;offset+=8){
   const rows=doc.files.slice(offset,offset+8),downloaded=await Promise.all(rows.map((file:any)=>get(file.key,file.version_id)));
   for(let i=0;i<rows.length;i++){const file=rows[i],value=downloaded[i];assert.equal(value.length,file.bytes);assert.equal(contentHash(value),file.sha256);
    objects[JSON.stringify([file.key,file.version_id])]=value.toString('base64');bytes+=value.length;}
  }
  verdicts.push({stage:ref.stage,manifestHash:ref.sha256,files:doc.files.length,bytes});
 }
 const fixture={schemaVersion:'LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1',cloud:false,parentStoreSimulated:true,campaign,configurationHash,images,refs,verdicts,objects},
  fixtureRaw=Buffer.from(JSON.stringify(fixture)),fixtureHash=contentHash(fixtureRaw),directory=join(root,'artifacts/step14b',`pilot-lineage-runtime-${fixtureHash.slice(7,23)}`);
 try{await mkdir(directory,{recursive:false});await writeFile(join(directory,'fixture.json'),fixtureRaw,{flag:'wx'});}catch(error:any){
  if(error?.code!=='EEXIST')throw error;assert((await readFile(join(directory,'fixture.json'))).equals(fixtureRaw),'existing fixture differs');
 }
 const generation=JSON.parse(Buffer.from(objects[JSON.stringify([refs[0].key,refs[0].version_id])],'base64').toString()),
  selection=JSON.parse(Buffer.from(objects[JSON.stringify([refs[3].key,refs[3].version_id])],'base64').toString()),
  generationInner=generation.files.find((f:any)=>f.path==='manifest.json'),selectionInner=selection.files.find((f:any)=>f.path==='manifest.json'),
  g=JSON.parse(Buffer.from(objects[JSON.stringify([generationInner.key,generationInner.version_id])],'base64').toString()),
  s=JSON.parse(Buffer.from(objects[JSON.stringify([selectionInner.key,selectionInner.version_id])],'base64').toString());
 const evidence={schemaVersion:'research-fast-path.pilot-selection-lineage-diagnostic.1',campaign,configurationHash,terminalEvidence:'sha256:1214b16c1531ddffaf3789711d35c837d99ebd93bc22977bb5953e89d92696d2',
  acceptedSelectionManifest:selectionInner.sha256,generationContexts:g.entries.length,selectionContexts:s.entries.length,
  firstSelectionIndex:s.entries[0].context_index,legacyHeldFilePresent:selection.files.some((f:any)=>f.path==='v2-held-out.json'),
  allPilotReceipts:refs.every((ref:any)=>JSON.parse(Buffer.from(objects[JSON.stringify([ref.key,ref.version_id])],'base64').toString()).files.some((f:any)=>f.path==='pilot-stage-receipt.json')),
  exactVersionReads:calls,totalBytes:verdicts.reduce((n,v)=>n+v.bytes,0),fixtureHash,awsWrites:0};
 const evidenceRaw=Buffer.from(JSON.stringify(evidence,null,2)+'\n');await writeFile(join(directory,'diagnostic.redacted.json'),evidenceRaw,{flag:'wx'}).catch(async(error:any)=>{
  if(error?.code!=='EEXIST')throw error;assert((await readFile(join(directory,'diagnostic.redacted.json'))).equals(evidenceRaw),'existing evidence differs');});
 console.log(JSON.stringify({status:'PASS_EXACT_PILOT_LINEAGE_CAPTURE',directory:relative(root,directory).replaceAll('\\','/'),fixtureHash,
  evidenceHash:contentHash(evidenceRaw),calls,awsWrites:0,totalBytes:evidence.totalBytes},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{s3.destroy();sfn.destroy();});
