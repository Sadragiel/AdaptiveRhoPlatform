import test from 'node:test';import assert from 'node:assert/strict';
import {scientificPublicationVolumeV2,scientificMaterializationVolumeV2,scientificMonitorVolumeV2,scientificWorkerIoComponentsV2,distinguishedPointRequestVolumeV2,dynamoReadHalfUnitsV2,dynamoWriteUnitsV2,costMicroUsdV2} from '../lib/scientific-request-volume-v2.js';
import {publishScientificResultV2} from '../lib/scientific-result-publisher-v2.js';
import {scientificWorkerHostVolumeV2} from '../lib/scientific-request-volume-v2.js';
test('host envelope includes one-shot claims for failed starts and three report attempts',()=>{
 const p=scientificWorkerHostVolumeV2(8,3);
 assert.equal(p.maximumStrongGetAttempts,132);
 assert.equal(p.maximumTransactionAttempts,11);assert.equal(p.maximumPutItems,11);
 assert.equal(p.maximumConditionCheckItems,38);assert.equal(p.wholeCampaignAuditComplete,false);
 assert.equal(scientificWorkerHostVolumeV2(1,0).maximumStrongGetAttempts,15);
 assert.equal(scientificWorkerHostVolumeV2(1,1).maximumStrongGetAttempts,19);
 assert.equal(scientificWorkerHostVolumeV2(0,0).maximumTransactionAttempts,0);
});
test('host envelope rejects invalid, inconsistent and overflowing counts',()=>{
 for(const n of [-1,NaN,Infinity,1.5])assert.throws(()=>scientificWorkerHostVolumeV2(n,0));
 assert.throws(()=>scientificWorkerHostVolumeV2(2,3));
 assert.throws(()=>scientificWorkerHostVolumeV2(8,-1));
 assert.throws(()=>scientificWorkerHostVolumeV2(Number.MAX_SAFE_INTEGER,0));
});
const configurationHash='sha256:'+'a'.repeat(64),campaign='v2-volume-fixture';
const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:campaign,configuration_hash:configurationHash,dependencies:[],task_token:'fixture'});
test('worker component envelope covers all eight starts at independent stage maxima',()=>{
 const p=scientificWorkerIoComponentsV2(campaign,configurationHash,420);
 assert.equal(p.maximumMonitorGets,13512);assert.equal(p.maximumAttachmentGets,240);
 assert.equal(p.maximumMaterializationGets,192);
 assert.equal(p.maximumPublishedBytes,802097152);
 assert.equal(p.maximumComponentStrongGets,p.maximumPublicationGuardGets+192+240+13512);
 assert(p.maximumS3GetAttempts>p.maximumS3PutAttempts);
 assert.equal(p.wholeCampaignAuditComplete,false);assert(p.exclusions.includes('control-table-writes'));
});
test('materialization counts full ancestry once for S3, twice for uncached verification',()=>{
 const p=scientificMaterializationVolumeV2(campaign,configurationHash,'selection');
 const expected=['generation','evaluation','training'].reduce((n,s)=>n+scientificPublicationVolumeV2(campaign,configurationHash,s as any).maximumObjects,0);
 assert.equal(p.maximumS3Gets,expected+1);assert.equal(p.maximumCampaignGets,4);assert.equal(p.maximumCompletionGets,12);
 assert.equal(p.maximumDownloadedBytes,101048576);
 const first=scientificMaterializationVolumeV2(campaign,configurationHash,'generation');
 assert.equal(first.maximumS3Gets,1);assert.equal(first.maximumCompletionGets,0);assert.equal(first.maximumDownloadedBytes,262144);
 assert.throws(()=>scientificMaterializationVolumeV2(campaign,configurationHash,'unknown' as any));
});
test('monitor includes initial and final checks plus full deadline for every process start',()=>{
 const p=scientificMonitorVolumeV2(420,8);
 assert.equal(p.maximumChecks,3376);assert.equal(p.maximumCampaignGets,6760);
 assert.equal(p.maximumStrongGets,13512);assert.equal(p.maximumBindingGets,3376);
 assert.equal(scientificMonitorVolumeV2(420,0).maximumStrongGets,0);
 for(const n of [0,601,1.5,NaN])assert.throws(()=>scientificMonitorVolumeV2(n,8));
 assert.throws(()=>scientificMonitorVolumeV2(420,Number.MAX_SAFE_INTEGER));
});
test('DP bound includes failed third process and all lease attempts, not every walk step',()=>{
 const p=distinguishedPointRequestVolumeV2(64,2,3,3);
 assert.equal(p.maximumSubmittedRecords,288);
 assert.equal(p.maximumPutAttempts,864);assert.equal(p.maximumStrongGetAttempts,576);
 assert.equal(p.wholeCampaignAuditComplete,false);
 assert.equal(distinguishedPointRequestVolumeV2(65,2,3,3).maximumSubmittedRecords,297);
 assert.equal(distinguishedPointRequestVolumeV2(64,2,3,0).maximumPutAttempts,0);
});
test('DP bound rejects invalid and overflowing envelopes',()=>{
 for(const n of [-1,1.5,NaN,Infinity])assert.throws(()=>distinguishedPointRequestVolumeV2(64,2,3,n));
 assert.throws(()=>distinguishedPointRequestVolumeV2(64,65,3,3));
 assert.throws(()=>distinguishedPointRequestVolumeV2(64,2,0,3));
 assert.throws(()=>distinguishedPointRequestVolumeV2(Number.MAX_SAFE_INTEGER,1,3,3));
});
test('manifest byte cap is tighter than file-count cap for fixed campaign identity',()=>{
 const p=scientificPublicationVolumeV2(campaign,configurationHash,'generation');
 assert(p.maximumFileEntries<4096);assert((p.maximumFileEntries+1)*p.minimumEntryBytes>262144);
 assert.equal(p.maximumPutRequests,p.maximumFileEntries+1);assert.equal(p.maximumGuardCalls,2*p.maximumObjects+1);
 assert.equal(p.wholeCampaignAuditComplete,false);
});
test('real publisher request counts depend on unique hashes and include manifest plus final guard',async()=>{
 const map=new Map<string,Buffer>();let puts=0,gets=0,guards=0;
 await publishScientificResultV2(body,'generation',configurationHash,[{path:'manifest.json',bytes:Buffer.from('{}')},{path:'duplicate.json',bytes:Buffer.from('{}')},{path:'data.json',bytes:Buffer.from('[]')}],{
  guard:async()=>{guards++;},putIfAbsent:async(k,b)=>{puts++;map.set(k,Buffer.from(b));return 'v1';},read:async(k)=>{gets++;return map.get(k)!;}
 },new AbortController().signal);
 assert.deepEqual({puts,gets,guards},{puts:3,gets:3,guards:7});
});
test('one more than derived file bound is rejected before any storage or guard call',async()=>{
 const p=scientificPublicationVolumeV2(campaign,configurationHash,'generation');let io=0;
 const files=Array.from({length:p.maximumFileEntries+1},(_,i)=>({path:i===0?'manifest.json':`f${i}.json`,bytes:Buffer.from(String(i))}));
 await assert.rejects(publishScientificResultV2(body,'generation',configurationHash,files,{guard:async()=>{io++;},putIfAbsent:async()=>{io++;return 'v1';},read:async()=>{io++;return Buffer.alloc(0);}},new AbortController().signal),/size/);
 assert.equal(io,0);
});
test('DynamoDB rounding includes minimum reads, each item and transaction multipliers',()=>{
 assert.equal(dynamoReadHalfUnitsV2(0,1,'eventual'),1);
 assert.equal(dynamoReadHalfUnitsV2(4096,3,'strong'),6);
 assert.equal(dynamoReadHalfUnitsV2(4097,3,'transactional'),24);
 assert.equal(dynamoWriteUnitsV2(1024,3,false),3);
 assert.equal(dynamoWriteUnitsV2(1025,3,true),12);
 assert.equal(costMicroUsdV2(8,125,2),1); // eight half-RRUs at125nanoUSD/RRU
 assert.equal(costMicroUsdV2(1000000,625),625000);
 for(const n of [-1,1.5,NaN,Infinity])assert.throws(()=>dynamoReadHalfUnitsV2(n,1,'strong'));
 assert.throws(()=>costMicroUsdV2(Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER));
});
