/** Offline only: preserve five validator-pinned settings and freeze two fixed
 * execution partitions. No AWS clients, processes, training or Rho execution. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificWorkKeyV2,type ScientificStageV2} from '../lib/scientific-work-contract-v2.js';
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523');
const scopeBytes=readFileSync(join(source,'validator-scope.json'));
const preparation=JSON.parse(readFileSync(join(source,'preparation.json'),'utf8'));
const scope=JSON.parse(scopeBytes.toString('utf8'));
assert.equal(contentHash(scopeBytes),preparation.scopeHash);
assert.equal(preparation.scopeHash,'sha256:90b460fdc9d661765125b7776fd3270bb532b1e809f4825ea774d8336ee843c9');
assert.equal(scope.cloud_execution,true);
assert.equal(scope.campaign,preparation.campaign);
assert.equal(scope.configuration_hash,preparation.configurationHash);
const items:{stage:ScientificStageV2;name:string;bytes:Buffer}[]=[];
for(const stage of ['generation','evaluation','training','selection','reduction'] as const){
 const bytes=readFileSync(join(source,'settings',stage+'.json'));
 assert.deepEqual(bytes,Buffer.from(scope.settings[stage],'base64'));
 assert.equal(contentHash(bytes),scope.settings_hashes[stage]);
 assert.equal(contentHash(bytes),preparation.settingsHashes[stage]);
 assert.equal(JSON.parse(bytes.toString('utf8')).experiment_id,scope.campaign);
 items.push({stage,name:stage+'.json',bytes});
}
// Exact fixed smoke profile required by scientific-execution-partition-v2.ts;
// these are configuration files, not generated experimental observations.
for(const partition of [0,1])items.push({stage:'execution',name:`execution-${partition}.json`,bytes:Buffer.from(JSON.stringify({
 schema_version:'2.0.0',experiment_id:scope.campaign,configuration_hash:scope.configuration_hash,
 partition_index:partition,partition_count:2,walk_count:64,distinguished_bits:3,max_segment_steps:1024,policy:'multi_criteria'
}))});
assert.equal(items.length,7);assert.equal(new Set(items.map(i=>contentHash(i.bytes))).size,7);
const directory=join(root,'artifacts/step14b','launch-settings-'+randomUUID());mkdirSync(directory);
const objects=items.map(({stage,name,bytes})=>{
 const sha256=contentHash(bytes),key=scientificWorkKeyV2(scope.campaign,scope.configuration_hash,stage)+'/settings/'+sha256.slice(7);
 writeFileSync(join(directory,name),bytes,{flag:'wx'});
 assert.equal(contentHash(readFileSync(join(directory,name))),sha256);
 return {stage,file:name,key,sha256,bytes:bytes.length,version_id:null};
});
const manifest={schema:'14B.launch-settings-publication.1',campaign:scope.campaign,configurationHash:scope.configuration_hash,
 scopeHash:preparation.scopeHash,bucket:'adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1',objects,
 totalBytes:objects.reduce((n,o)=>n+o.bytes,0),localOnly:true,uploaded:false,launchAuthorized:false,
 requiredPublicationGuards:['explicit approval','versioning Enabled','no overwrite: If-None-Match *','exact version SHA-256 and length readback','stop on AccessDenied'],
 missing:['S3 version IDs','versioned launch plan','final overhead allocation and funding approval','deployment and runtime approvals']};
writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({directory:relative(root,directory).replaceAll('\\','/'),objects:objects.length,totalBytes:manifest.totalBytes,uploaded:false}));
