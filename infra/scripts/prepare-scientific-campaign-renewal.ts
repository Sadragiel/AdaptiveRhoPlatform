/** LOCAL ONLY. No AWS imports, credentials or cloud calls. Does not generate a
 * runnable operator packet: real publication/deployment receipts are mandatory. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {prepareScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {ScientificStageV2} from '../lib/scientific-work-contract-v2.js';
const root=resolve(__dirname,'../..');assert.equal(process.argv.length,2,'no inputs/clock/old campaign override');
const oldDir=join(root,'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523');
const settingsDir=join(root,'artifacts/step14b/launch-settings-eefd3744-c383-4ae8-8dbc-40a53036f0a9');
const sourceScope=readFileSync(join(oldDir,'validator-scope.json'));
const plan=JSON.parse(readFileSync(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
const inputs=JSON.parse(readFileSync(join(settingsDir,'manifest.json'),'utf8')).objects.map((s:{stage:ScientificStageV2;file:string})=>({...s,body:readFileSync(join(settingsDir,s.file))}));
const id=randomUUID().replaceAll('-',''),p=prepareScientificCampaignRenewalV2(sourceScope,
 'sha256:90b460fdc9d661765125b7776fd3270bb532b1e809f4825ea774d8336ee843c9',plan,inputs,'v2-'+id);
const directory=join(root,'artifacts/step14b/campaign-renewal-'+id);mkdirSync(directory);mkdirSync(join(directory,'settings'));mkdirSync(join(directory,'validator-package'));
const save=(path:string,bytes:string|Uint8Array)=>writeFileSync(join(directory,path),bytes,{flag:'wx'});
const json=(path:string,value:unknown)=>save(path,JSON.stringify(value,null,2));
for(const item of p.settings)save('settings/'+item.file,item.body);
save('validator-package/validator-scope.json',p.scopeBytes);
// Overlay only the frozen scope. Inherit all installed code/dependencies from
// the exact already-tested image, not the mutable local Python working tree.
save('validator-package/Dockerfile','FROM adaptive-rho-validator:cloud-162baf2d140d4d56a23e81f2448f6523@sha256:9bd83aa0ba2eecd657190902fff7d148ac16605c7282c0cf9788d8300adcdd3c\nCOPY validator-scope.json /app/validator-scope.json\n');
const manifest={schema:'14B.campaign-renewal.1',createdAt:new Date().toISOString(),campaign:p.campaign,oldCampaign:p.oldCampaign,
 configurationHash:p.configurationHash,scopeHash:p.scopeHash,sourceScopeHash:contentHash(sourceScope),
 settings:p.settings.map(({body,...item})=>({...item,file:'settings/'+item.file,version_id:null})),
 imageTag:'step14b-scientific-validator-'+id,validatorImageDigest:null,
 preserved:['scientific settings except experiment_id','seeds','6 worker images/task definitions','configuration hash','envelope8starts/2concurrent/1vCPU/2GiB','all old journals/records/reservations'],
 required:['read-only live baseline/idle/version checks','approved new scope image + observer/dispatcher ZIP publication','7 settings publications and exact returned versions','bound launch plan publication/version',
  'approved campaign-scoped policy/pin rebinding and dev change sets','postdeploy immutable version/effective permission readback','fresh budget/window + separate exact-run approval'],
 deadline:null,deployable:false,registered:false,funded:false,awsCalls:0,launchAuthorized:false};
json('manifest.json',manifest);console.log(JSON.stringify({directory:relative(root,directory).replaceAll('\\','/'),campaign:p.campaign,scopeHash:p.scopeHash,settings:7,awsCalls:0,deployable:false}));
