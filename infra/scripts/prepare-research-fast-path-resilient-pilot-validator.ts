/** Local-only campaign-bound validator build context. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {prepareResearchFastPathPilotCampaign} from '../lib/research-fast-path-pilot-campaign.js';

assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),campaign='v2-adaptive-e2e-20261103130000',
 out=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-resilient-pilot-validator-20261103'),pilot=join(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const settings=files.map(file=>({stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,body:readFileSync(join(pilot,'settings',file))})) as any,
 scope=JSON.parse(readFileSync(join(pilot,'validator-scope-input.json'),'utf8')),plan=JSON.parse(readFileSync(join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json'),'utf8')),
 prepared=prepareResearchFastPathPilotCampaign(settings,scope,plan,campaign);
assert.equal(prepared.scopeHash,'sha256:76b1f3e0c4a54caed186b4b6794f0e050a7cc682007d085dd1e6bbe4e56d8f2f');
mkdirSync(out,{recursive:false});mkdirSync(join(out,'package'));
writeFileSync(join(out,'package/validator-scope.json'),prepared.scopeBytes,{flag:'wx'});
writeFileSync(join(out,'package/Dockerfile'),'FROM adaptive-rho-validator:adaptive-upstream-base@sha256:e5ad6b79d49fdd18a3a8048dbfb505d3ccc764b39c2dcbdb201c7410f73c4844\nCOPY validator-scope.json /app/validator-scope.json\n',{flag:'wx'});
const tag='adaptive-rho-validator:resilient-pilot-20261103130000',manifest={schemaVersion:'research-fast-path.resilient-pilot-validator.1',campaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,
 baseDigest:'sha256:e5ad6b79d49fdd18a3a8048dbfb505d3ccc764b39c2dcbdb201c7410f73c4844',localTag:tag,remoteTag:'step5-resilient-pilot-20261103130000',dockerfileSha256:sha(readFileSync(join(out,'package/Dockerfile'))),scopeSha256:sha(Buffer.from(prepared.scopeBytes)),published:false};
writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(manifest,null,2));
