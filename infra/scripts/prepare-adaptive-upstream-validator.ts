/** LOCAL ONLY: freeze scope/settings for the approved local envelope. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),args=process.argv.slice(2);
assert.equal(args.length,1);assert(/^adaptive-operational-audit-[a-f0-9-]{36}$/.test(args[0]));
const src=join(art,args[0]),audit=JSON.parse(readFileSync(join(src,'audit.json'),'utf8')),scope=readFileSync(join(src,'draft-validator-scope.json')),
 approved=readFileSync(join(root,'configs/adaptive-technical-envelope.json'));
assert(audit.frozenHostSourcesUnchanged);assert.equal(audit.draftInputs.scientificSettingsApprovedForLocalPreparation,true);
assert.equal(contentHash(approved),audit.draftInputs.technicalEnvelopeHash);assert.equal(contentHash(scope),audit.draftInputs.scopeHash);
const id=randomUUID().replaceAll('-',''),directory=join(art,'adaptive-upstream-validator-'+id),baseDigest='sha256:e5ad6b79d49fdd18a3a8048dbfb505d3ccc764b39c2dcbdb201c7410f73c4844';
mkdirSync(directory);mkdirSync(join(directory,'package'));mkdirSync(join(directory,'settings'));
const save=(p:string,v:string|Uint8Array)=>writeFileSync(join(directory,p),v,{flag:'wx'});
save('package/validator-scope.json',scope);
save('package/Dockerfile',`FROM adaptive-rho-validator:adaptive-upstream-base@${baseDigest}\nCOPY validator-scope.json /app/validator-scope.json\n`);
for(const s of audit.draftInputs.settings){assert(/^draft-settings\/[A-Za-z0-9._-]+$/.test(s.file));const bytes=readFileSync(join(src,s.file));
 assert.equal(contentHash(bytes),s.sha256);save('settings/'+s.file.split('/')[1],bytes);}
const manifest={schemaVersion:'14B.adaptive-upstream-validator-package.1',campaign:audit.upstream.newParent,configurationHash:audit.draftInputs.configurationHash,
 scopeHash:audit.draftInputs.scopeHash,sourceScopeHash:audit.draftInputs.sourceScopeHash,baseDigest,localTag:'adaptive-rho-validator:adaptive-upstream-'+id,
 imageTag:'step14b-adaptive-upstream-validator-'+id,settings:audit.draftInputs.settings.map((s:any)=>({...s,file:'settings/'+s.file.split('/')[1]})),
 audit:args[0],technicalEnvelopeHash:contentHash(approved),awsCalls:0,published:false,deployable:false,launchAuthorized:false};
save('manifest.json',JSON.stringify(manifest,null,2));console.log(JSON.stringify({directory,...manifest}));
