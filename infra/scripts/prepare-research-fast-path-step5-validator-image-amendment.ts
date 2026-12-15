/** LOCAL ONLY: materialize the campaign-bound validator image context omitted by the V2 packet. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),campaign='v2-adaptive-e2e-20261011185603',account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/,'explicit account binding required');
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(base,'step5-runtime-iam-repair-proposal-v2-20261011');
const out=join(base,'step5-validator-image-amendment-20261011');
const original=join(root,'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03');
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const save=(path:string,bytes:Buffer|string)=>writeFileSync(join(out,path),bytes,{flag:'wx'});
assert.equal(sha(readFileSync(join(proposal,'packet.json'))),'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be');
const sourceManifest=JSON.parse(readFileSync(join(original,'manifest.json'),'utf8'));
const oldScope=readFileSync(join(original,'package/validator-scope.json'));
assert.equal(contentHash(oldScope),sourceManifest.scopeHash);
const oldPlan=JSON.parse(readFileSync(join(root,'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json'),'utf8'));
const sourcePlan=JSON.parse(readFileSync(join(base,'step4-launch-plan-20261010/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const mapping=JSON.parse(readFileSync(join(base,'step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f/settings-publications.redacted.json'),'utf8'));
const originalSettings=['generation','evaluation','training','selection','execution-0','execution-1','reduction'].map(file=>({
 stage:file.startsWith('execution-')?'execution':file,file:file+'.json',body:readFileSync(join(original,'settings',file+'.json'))}));
const current=prepareNamedScientificCampaignRenewalV2(oldScope,sourceManifest.scopeHash,oldPlan,originalSettings as any,'v2-adaptive-e2e-20261009125600');
const sourceSettings=mapping.map((row:any)=>({stage:row.stage,file:row.file,body:Buffer.from(row.targetBodyBase64,'base64')}));
const prepared=prepareNamedScientificCampaignRenewalV2(current.scopeBytes,current.scopeHash,sourcePlan,sourceSettings,campaign);
const packet=JSON.parse(readFileSync(join(proposal,'packet.json'),'utf8'));
assert.equal(prepared.scopeHash,packet.settings.newScopeHash);
mkdirSync(out);mkdirSync(join(out,'package'));
save('package/validator-scope.json',Buffer.from(prepared.scopeBytes));
save('package/Dockerfile',`FROM adaptive-rho-validator:adaptive-upstream-base@${sourceManifest.baseDigest}\nCOPY validator-scope.json /app/validator-scope.json\n`);
const tag='research-fast-path-step5-'+randomUUID().replaceAll('-','');
const preparation={schemaVersion:'research-fast-path.step5-validator-image-amendment.1',campaign,scopeHash:prepared.scopeHash,
 baseDigest:sourceManifest.baseDigest,localTag:`adaptive-rho-validator:${tag}`,remoteTag:`step5-${tag}`,
 context:{dockerfileSha256:sha(readFileSync(join(out,'package/Dockerfile'))),scopeSha256:sha(Buffer.from(prepared.scopeBytes))},
 reason:'The validator scope is embedded at /app/validator-scope.json; a distinct campaign scope cannot safely reuse the previous campaign image.',
 amendsPacket:'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be',awsCalls:0,awsWrites:0,published:false};
save('preparation.json',JSON.stringify(preparation,null,2)+'\n');
console.log(JSON.stringify({directory:out,...preparation},null,2));
