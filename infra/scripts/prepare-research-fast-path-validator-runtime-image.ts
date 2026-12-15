/** Build and verify the campaign-bound validator image locally. No AWS call. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {
  assertCampaignBoundValidatorImage,
  prepareResearchFastPathPilotCampaign,
} from '../lib/research-fast-path-pilot-campaign.js';

const [campaign,outRelative,...extra]=process.argv.slice(2);
assert.equal(extra.length,0,'expected target campaign and output directory only');
assert.match(campaign??'',/^v2-adaptive-e2e-[0-9]{14}$/,'target campaign required');
assert(outRelative&&!outRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(outRelative),'repository-relative output directory required');
const root=resolve(__dirname,'../..');
const baseReference=process.env.RESEARCH_FAST_PATH_VALIDATOR_BASE_REFERENCE??'';
assert.match(baseReference,/^[0-9]{12}\.dkr\.ecr\.us-east-1\.amazonaws\.com\/adaptive-rho-dev-workers:[A-Za-z0-9._-]+$/,
  'exact local validator base reference required');
const localTag=`adaptive-rho-validator:qualification-${campaign.slice(-14)}`;
const remoteTag=`step5-validator-qualified-${campaign.slice(-14)}`;
const out=resolve(root,outRelative);assert(out.startsWith(root+'\\'));
const pilot=join(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const settings=files.map(file=>({
  stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,
  body:readFileSync(join(pilot,'settings',file)),
})) as any;
const scope=JSON.parse(readFileSync(join(pilot,'validator-scope-input.json'),'utf8'));
const plan=JSON.parse(readFileSync(join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json'),'utf8'));
const prepared=prepareResearchFastPathPilotCampaign(settings,scope,plan,campaign);
const base=JSON.parse(execFileSync('docker',['image','inspect',baseReference],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];
const baseDigest=base.Id as string;assert.match(baseDigest,/^sha256:[a-f0-9]{64}$/,'local validator base digest');
assert.equal(base.Os,'linux');assert.equal(base.Architecture,'amd64');
assert(!existsSync(out),'output directory already exists');mkdirSync(out,{recursive:true});mkdirSync(join(out,'package'));
writeFileSync(join(out,'package/validator-scope.json'),prepared.scopeBytes,{flag:'wx'});
writeFileSync(join(out,'package/Dockerfile'),`FROM ${baseReference}@${baseDigest}\nCOPY validator-scope.json /app/validator-scope.json\n`,{flag:'wx'});
execFileSync('docker',['build','--platform','linux/amd64','--provenance=false','--network','none','--pull=false','--tag',localTag,join(out,'package')],{
  encoding:'utf8',windowsHide:true,timeout:600000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],
});
const image=JSON.parse(execFileSync('docker',['image','inspect',localTag],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];
assert.equal(image.Os,'linux');assert.equal(image.Architecture,'amd64');assert.match(image.Id,/^sha256:[a-f0-9]{64}$/);
const replay=JSON.parse(execFileSync('docker',['run','--rm','--network','none','--entrypoint','/usr/local/bin/python3.12',localTag,'-c',
  'import hashlib,json; p="/app/validator-scope.json"; b=open(p,"rb").read(); s=json.loads(b); print(json.dumps({"scopeSha256":"sha256:"+hashlib.sha256(b).hexdigest(),"campaign":s["campaign"],"configurationHash":s["configuration_hash"]}))'],{
  encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6,stdio:['ignore','pipe','pipe'],
}));
const binding=assertCampaignBoundValidatorImage(prepared,{
  campaign:replay.campaign,configurationHash:replay.configurationHash,scopeHash:prepared.scopeHash,
  scopeSha256:replay.scopeSha256,imageDigest:image.Id,baseDigest,
});
const manifest={schemaVersion:'research-fast-path.campaign-bound-validator-image.1',...binding,
  localTag,remoteTag,dockerfileSha256:sha(readFileSync(join(out,'package/Dockerfile'))),published:false,
  networkDisabledReplay:'PASS'};
writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS',directory:out,manifest},null,2));
