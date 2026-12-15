/** Local immutable preparation from the most recent consumed campaign.
 * No AWS calls, credentials, clock-bound grants or runnable packet. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),id='74484543a86f468d9a9264ac4884a266';
const dir=join(root,'artifacts/step14b/observer-repair-'+id);
const oldDir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
assert(existsSync(join(dir,'APPROVAL.md')));assert(!existsSync(join(dir,'manifest.json')),'identity already frozen; inspect, do not regenerate');
const old=read(join(oldDir,'manifest.json')),plan=read(join(oldDir,'publication/launch-plan.redacted.json'));
const closure=read(join(oldDir,'operator/safe-closure-14d4ac57-3b8a-4837-b7ff-09db396b4422.json'));
assert(closure.cancelled);assert.equal(closure.campaign,old.campaign);assert.equal(closure.reservedMicroUsd,973440);
const p=prepareScientificCampaignRenewalV2(readFileSync(join(oldDir,'validator-package/validator-scope.json')),old.scopeHash,plan,
 old.settings.map((s:any)=>({stage:s.stage,file:basename(s.file),body:readFileSync(join(oldDir,s.file))})),'v2-'+id);
mkdirSync(join(dir,'settings'));mkdirSync(join(dir,'validator-package'));
const save=(name:string,body:string|Uint8Array)=>writeFileSync(join(dir,name),body,{flag:'wx'});
for(const s of p.settings)save('settings/'+s.file,s.body);
save('validator-package/validator-scope.json',p.scopeBytes);
const manifest={schema:'14B.observer-repair-renewal.1',createdAt:new Date().toISOString(),campaign:p.campaign,oldCampaign:p.oldCampaign,
 configurationHash:p.configurationHash,scopeHash:p.scopeHash,sourceScopeHash:old.scopeHash,
 settings:p.settings.map(({body,...s})=>({...s,file:'settings/'+s.file,version_id:null})),
 imageTag:'step14b-scientific-validator-'+id,validatorImageDigest:null,
 baseline:{ExecutionPlane:{path:'deployment-recovery/ExecutionPlane.redacted.json',sha256:'sha256:bf79d0c4a70fdbe11a001dd79a588710f72c8b93edd63be4e4bc44108e290fbd'},ControlPlane:{path:'deployment-recovery/ControlPlane.redacted.json',sha256:'sha256:8e1226fbc5755b2c54a2f2805270bc5368470e6896bb0525dcf51cb4b67157e7'}},
 reusedZipReceipts:['observer','launching-dispatcher'].map(kind=>({kind,source:'../campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/publication/'+kind+'-verified.json',requiresFreshReadback:true})),
 oldValidatorDigest:'sha256:d93f5df247d29da6ec9fc5fa36c6e95db8325b6bee97783eb441b1cef9286421',
 newLogicOnly:'Observe.Arguments.Payload projects request and attempt',deadline:null,deployable:false,registered:false,funded:false,launchAuthorized:false,awsCalls:0};
assert.equal(contentHash(p.scopeBytes),manifest.scopeHash);
save('manifest.json',JSON.stringify(manifest,null,2));
console.log(JSON.stringify({campaign:p.campaign,scopeHash:p.scopeHash,settings:7,awsCalls:0,deployable:false}));
