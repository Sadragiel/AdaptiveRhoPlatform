import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {encodeValidatorScopeV2} from '../lib/scientific-validator-scope-config-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {prepareScientificCampaignRenewalV2,prepareAdaptiveUpstreamRenewalV2,bindRenewedLaunchPlanV2} from '../lib/scientific-campaign-renewal-v2.js';
function fixture(){
 const campaign='v2-'+'a'.repeat(32),next='v2-'+'b'.repeat(32),h='sha256:'+'a'.repeat(64),account='000000000000';
 const settings=scientificStagesV2.flatMap(stage=>(stage==='execution'?[0,1]:[0]).map(i=>({stage,file:stage==='execution'?`execution-${i}.json`:`${stage}.json`,body:Buffer.from(JSON.stringify({experiment_id:campaign,configuration_hash:h,seed:17,partition_index:i}))})));
 const plan:any={version:'14B.launch-plan.1',account,campaignId:campaign,configurationHash:h,network:{subnet:'subnet-12345678',securityGroup:'sg-12345678',capacityProvider:'FARGATE'},
  stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-scientific-${stage}:1`,imageDigest:h,codeRevision:'a'.repeat(40),workerSeconds:420,
   settings:settings.filter(s=>s.stage===stage).map(s=>({key:scientificWorkKeyV2(campaign,h,stage)+'/settings/'+contentHash(s.body).slice(7),sha256:contentHash(s.body),bytes:s.body.length,version_id:'old-'+s.file}))}]))};
 const scope={campaign,configuration_hash:h,cloud_execution:true,policy:'multi_criteria',source_hash:h,images:Object.fromEntries(scientificStagesV2.map(s=>[s,h])),
  settings:Object.fromEntries(settings.filter(s=>s.stage!=='execution').map(s=>[s.stage,s.body.toString('base64')])),settings_hashes:Object.fromEntries(settings.filter(s=>s.stage!=='execution').map(s=>[s.stage,contentHash(s.body)]))};
 const encoded=encodeValidatorScopeV2(scope);return {campaign,next,settings,plan,encoded};
}
test('renewal changes only identity and derived hashes, leaves source immutable, binds real-receipt shape',()=>{
 const f=fixture(),before=JSON.stringify(f),p=prepareScientificCampaignRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,f.next);
 assert.equal(JSON.stringify(f),before);assert.notEqual(p.scopeHash,f.encoded.hash);assert.equal(p.settings.length,7);
 for(const item of p.settings){const source=f.settings.find(s=>s.file===item.file)!;
  assert.deepEqual({...JSON.parse(Buffer.from(item.body).toString()),experiment_id:f.campaign},JSON.parse(source.body.toString()));}
 const receipts=p.settings.map((s,i)=>({key:s.key,sha256:s.sha256,bytes:s.bytes,version_id:'synthetic-new-'+i}));
 const plan=bindRenewedLaunchPlanV2(f.plan,p,receipts);assert.equal(plan.campaignId,f.next);
 assert.deepEqual(plan.network,f.plan.network);
 for(const s of scientificStagesV2)assert.deepEqual({...plan.stages[s],settings:f.plan.stages[s].settings},f.plan.stages[s]);
});
test('consumed identity, bad hash, missing/duplicate/substituted settings are rejected',()=>{
 const f=fixture(),run=(settings=f.settings,id=f.next,hash=f.encoded.hash)=>prepareScientificCampaignRenewalV2(f.encoded.bytes,hash,f.plan,settings,id);
 assert.throws(()=>run(f.settings,f.campaign));assert.throws(()=>run(f.settings,'v2-invalid'));
 assert.throws(()=>run(f.settings,f.next,'sha256:'+'0'.repeat(64)));assert.throws(()=>run(f.settings.slice(1)));
 assert.throws(()=>run([...f.settings.slice(1),f.settings[1]]));
 const broken=structuredClone(f.settings);broken[0].body=Buffer.from('{}');assert.throws(()=>run(broken));
});
test('receipt binder rejects missing, old, duplicate, altered or unpublished versions',()=>{
 const f=fixture(),p=prepareScientificCampaignRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,f.next);
 const r=p.settings.map((s,i)=>({key:s.key,sha256:s.sha256,bytes:s.bytes,version_id:'synthetic-new-'+i}));
 assert.throws(()=>bindRenewedLaunchPlanV2(f.plan,p,r.slice(1)));
 assert.throws(()=>bindRenewedLaunchPlanV2(f.plan,p,[...r.slice(1),r[1]]));
 for(const delta of [{version_id:'PENDING'},{version_id:'null'},{version_id:'old-generation.json'},{sha256:'sha256:'+'0'.repeat(64)},{bytes:1},{key:'foreign'}]){
  const bad=structuredClone(r);Object.assign(bad[0],delta);assert.throws(()=>bindRenewedLaunchPlanV2(f.plan,p,bad));
 }
});

test('explicit adaptive renewal uses reviewed named profile; legacy UUID gate remains strict',()=>{
 const f=fixture(),profile=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/adaptive-retained-host-release-20260917/verified.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000')).readback.profile;
 const raw=JSON.stringify(profile),pin=contentHash(Buffer.from(raw)),before=JSON.stringify(f),p=prepareAdaptiveUpstreamRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,raw,pin);
 assert.equal(p.campaign,profile.parentCampaign);assert.equal(p.registryProfileHash,pin);assert.equal(p.deployable,false);assert.equal(p.launchAuthorized,false);
 assert.equal(JSON.stringify(f),before);assert.equal(p.settings.length,7);
 for(const item of p.settings){const source=f.settings.find(s=>s.file===item.file)!;
  assert.deepEqual({...JSON.parse(Buffer.from(item.body).toString()),experiment_id:f.campaign},JSON.parse(source.body.toString()));}
 const next=bindRenewedLaunchPlanV2(f.plan,p,p.settings.map((s,i)=>({key:s.key,sha256:s.sha256,bytes:s.bytes,version_id:'synthetic-adaptive-'+i})));
 assert.equal(next.campaignId,profile.parentCampaign);assert.deepEqual(next.network,f.plan.network);
 assert.throws(()=>prepareScientificCampaignRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,profile.parentCampaign));
 assert.throws(()=>prepareAdaptiveUpstreamRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,raw,'sha256:'+'0'.repeat(64)));
 for(const edit of [(p:any)=>p.parentCampaign=f.campaign,(p:any)=>p.executionEnvironment='local-simulation',(p:any)=>p.parentCampaign+='\n',(p:any)=>p.parentCampaign='../other',
  (p:any)=>p.runtime.cluster=p.runtime.cluster.replace('000000000000','111111111111')]){
  const bad=structuredClone(profile);edit(bad);const json=JSON.stringify(bad);
  assert.throws(()=>prepareAdaptiveUpstreamRenewalV2(f.encoded.bytes,f.encoded.hash,f.plan,f.settings,json,contentHash(Buffer.from(json))));
 }
});
