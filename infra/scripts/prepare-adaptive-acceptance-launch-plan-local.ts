/** LOCAL ONLY. Materializes the exact version-bound scientific parent launch
 * plan for the adaptive acceptance campaign from already verified immutable
 * settings and the retained task/network inventory. No AWS calls or writes. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {scientificStagesV2,type ScientificStageV2} from '../lib/scientific-work-contract-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
const prior=parseLaunchPlanV2(readFileSync(join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json')));
const publication=read('artifacts/step14b/adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329/complete.json');
assert.equal(publication.objects,10);assert.equal(publication.overwrites,0);assert.equal(publication.postIdle,true);assert.equal(publication.stacksUnchanged,true);
const campaignId='v2-adaptive-acceptance-20260917',configurationHash='sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e';
const refs=publication.verified.filter((v:any)=>v.kind==='setting');assert.equal(refs.length,7);
const settings=(stage:ScientificStageV2)=>refs.filter((v:any)=>v.name===stage||v.name.startsWith(stage+'-')).map((v:any)=>({key:v.key,version_id:v.version_id,sha256:v.sha256,bytes:v.bytes}));
const plan:LaunchPlanV2={version:'14B.launch-plan.1',account:prior.account,campaignId,configurationHash,network:structuredClone(prior.network),
 stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{...structuredClone(prior.stages[stage]),workerSeconds:120,settings:settings(stage)}])) as LaunchPlanV2['stages']};
const raw=JSON.stringify(plan),bytes=Buffer.from(raw),parsed=parseLaunchPlanV2(bytes);assert.deepEqual(parsed,plan);
for(const stage of scientificStagesV2)assert.equal(plan.stages[stage].settings.length,stage==='execution'?2:1);
const out=join(root,'artifacts/pre-pilot/adaptive-acceptance-release-v1');mkdirSync(out,{recursive:true});const target=join(out,'launch-plan.json');
if(existsSync(target))assert.equal(readFileSync(target,'utf8'),raw,'frozen adaptive launch plan changed');else writeFileSync(target,raw,{flag:'wx'});
const evidence={schemaVersion:'14B.adaptive-acceptance-launch-plan-local.1',campaignId,configurationHash,sha256:contentHash(bytes),bytes:bytes.length,
 key:`scientific-v2/launch-plans/${campaignId}/${contentHash(bytes).slice(7)}.json`,sourcePublicationHash:contentHash(readFileSync(join(root,'artifacts/step14b/adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329/complete.json'))),
 sourceTaskPlanHash:contentHash(readFileSync(join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json'))),awsCalls:0,awsWrites:0,published:false,launchAuthorized:false};
const evidencePath=join(out,'launch-plan.local-evidence.json'),evidenceRaw=JSON.stringify(evidence,null,2)+'\n';if(existsSync(evidencePath))assert.equal(readFileSync(evidencePath,'utf8'),evidenceRaw);else writeFileSync(evidencePath,evidenceRaw,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL',directory:relative(root,out),...evidence},null,2));
