/** Resolve the immutable pilot launch plan and validator scope from exact AWS
 * publication/cutover receipts. No AWS calls or mutations. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {resolvePilotRelease} from '../lib/pilot-release-resolver.js';

const root=resolve(__dirname,'../..');
const account=process.argv[2];
assert.match(account??'',/^\d{12}$/);
const bundle=join(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const publication=join(root,'artifacts/pre-pilot/20260918-pilot-publication/complete-65567478-a8e1-4724-8728-ca984a43f929.json');
const cutover=join(root,'artifacts/pre-pilot/20260918-pilot-runtime-cutover/verified-48b721bc-1500-4830-ae23-17ad9f26f6a8.json');
const oldPlanPath=join(root,'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/publication/launch-plan.redacted.json');
const out=join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const manifest=read(join(bundle,'manifest.json')),scopeInput=read(join(bundle,'validator-scope-input.json'));
const originalSourceHash=scopeInput.source_hash;
scopeInput.source_hash=contentHash(Buffer.concat(['scorer.py','train.py'].map(name=>readFileSync(join(root,'python/adaptive_rho/neural',name)))));
assert.equal(scopeInput.source_hash,'sha256:1488f87a459753257b336bf63fd6442567b6cfd14addb2224a6835d549c6acaa');
const published=read(publication),deployed=read(cutover);
assert.equal(published.campaign,manifest.campaign);assert.equal(published.overwrites,0);
assert.equal(deployed.stackStatus,'UPDATE_COMPLETE');assert.equal(deployed.workloads,0);assert(deployed.oldRevisionsRetained);
const oldPlan=JSON.parse(readFileSync(oldPlanPath,'utf8').replaceAll('<ACCOUNT_ID>',account));
const tasks=Object.fromEntries(Object.entries(deployed.tasks).map(([stage,value]:any)=>[stage,value.arn.replaceAll('<ACCOUNT_ID>',account)]));
const images={python:published.images.find((x:any)=>x.kind==='python')?.digest,execution:published.images.find((x:any)=>x.kind==='execution')?.digest};
const resolved=resolvePilotRelease({manifest,scopeInput,oldPlan,receipts:published.settings,tasks,images,codeRevision:'6d7b466af25e52d419254740b9fa75e9983b02d9'});
const files:Record<string,Buffer>={
 'launch-plan.json':resolved.planBytes,
 'validator-scope.json':Buffer.from(resolved.scopeBytes),
 'resolution.json':Buffer.from(JSON.stringify({schema:'pre-pilot-resolution.1',createdAt:new Date().toISOString(),campaign:manifest.campaign,
  manifestHash:contentHash(readFileSync(join(bundle,'manifest.json'))),publicationReceiptHash:contentHash(readFileSync(publication)),
  cutoverReceiptHash:contentHash(readFileSync(cutover)),launchPlanHash:resolved.planHash,validatorScopeHash:resolved.scopeHash,
  runtime:resolved.pilotRuntimeMigration,tasks,validatorSourceCorrection:{originalSourceHash,resolvedSourceHash:scopeInput.source_hash,
   reason:'the frozen draft hash did not match the exact scorer.py+train.py bytes in the published pilot Python image'},
  financialPass:false,launchAuthorized:false,awsCalls:0},null,2))
};
if(!existsSync(out))mkdirSync(out,{recursive:true});
for(const[name,bytes]of Object.entries(files)){
 const path=join(out,name);
 if(existsSync(path))assert.equal(contentHash(readFileSync(path)),contentHash(bytes),`existing ${name} differs`);
 else writeFileSync(path,bytes,{flag:'wx'});
}
console.log(JSON.stringify({status:'PASS',directory:out,launchPlanHash:resolved.planHash,validatorScopeHash:resolved.scopeHash,tasks,runtime:resolved.pilotRuntimeMigration,awsCalls:0}));
