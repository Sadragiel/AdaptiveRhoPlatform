import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {encodeValidatorScopeV2} from './scientific-validator-scope-config-v2.js';
import {scientificWorkKeyV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {parseAdaptiveRegistryProfile} from './adaptive-registered-hosts.js';

export interface RenewalSettingV2 {stage:ScientificStageV2;file:string;key:string;sha256:string;bytes:number;body:Uint8Array;}
/** Pure preparation, not registration/retry/permission. Only experiment identity
 * changes. All seeds, scientific settings, images and configuration hash remain.
 * Old publication versions MUST NOT be copied onto the new object keys. */
export function prepareScientificCampaignRenewalV2(oldScopeBytes:Uint8Array,expectedScopeHash:string,
 oldPlan:LaunchPlanV2,oldSettings:{stage:ScientificStageV2;file:string;body:Uint8Array}[],campaign:string){
 assert.match(campaign,/^v2-[a-f0-9]{32}$/);
 return prepareIdentityOnlyRenewal(oldScopeBytes,expectedScopeHash,oldPlan,oldSettings,campaign);
}
/** Offline named-campaign renewal for the reviewed fast path. This still only
 * derives bytes; it never claims publication, funding or launch authority. */
export function prepareNamedScientificCampaignRenewalV2(oldScopeBytes:Uint8Array,expectedScopeHash:string,
 oldPlan:LaunchPlanV2,oldSettings:{stage:ScientificStageV2;file:string;body:Uint8Array}[],campaign:string){
 assert.match(campaign,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);
 return prepareIdentityOnlyRenewal(oldScopeBytes,expectedScopeHash,oldPlan,oldSettings,campaign);
}
/** Explicit adaptive opt-in. The new name comes from the reviewed configured
 * host profile, not a free-form override to the legacy deployment runner.
 * This prepares bytes only; it does not approve scientific settings, establish
 * live profile freshness, publish objects, or renew consumed budget/grants. */
export function prepareAdaptiveUpstreamRenewalV2(oldScopeBytes:Uint8Array,expectedScopeHash:string,
 oldPlan:LaunchPlanV2,oldSettings:{stage:ScientificStageV2;file:string;body:Uint8Array}[],profileRaw:string,profileHash:string){
 const profile=parseAdaptiveRegistryProfile(profileRaw,profileHash);
 assert.equal(profile.executionEnvironment,'aws');assert.equal(profile.runtime.cluster.split(':')[4],oldPlan.account);
 return {...prepareIdentityOnlyRenewal(oldScopeBytes,expectedScopeHash,oldPlan,oldSettings,profile.parentCampaign),
  registryProfileHash:profileHash,launchAuthorized:false,deployable:false};
}
function prepareIdentityOnlyRenewal(oldScopeBytes:Uint8Array,expectedScopeHash:string,
 oldPlan:LaunchPlanV2,oldSettings:{stage:ScientificStageV2;file:string;body:Uint8Array}[],campaign:string){
 assert.equal(contentHash(oldScopeBytes),expectedScopeHash,'scope integrity');
 const old=JSON.parse(Buffer.from(oldScopeBytes).toString('utf8'));
 assert.equal(contentHash(encodeValidatorScopeV2(old).bytes),expectedScopeHash,'noncanonical scope');
 parseLaunchPlanV2(Buffer.from(JSON.stringify(oldPlan)));
 assert.match(campaign,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert(!/[\r\n]/.test(campaign));
 assert.notEqual(campaign,old.campaign,'consumed campaign cannot be renewed');
 assert.equal(old.campaign,oldPlan.campaignId);assert.equal(old.configuration_hash,oldPlan.configurationHash);
 assert.equal(old.cloud_execution,true);assert.equal(oldSettings.length,7);
 const expectedFiles=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
 assert.deepEqual(oldSettings.map(x=>x.file).sort(),expectedFiles.sort());
 const scope=structuredClone(old),settings:RenewalSettingV2[]=[];scope.campaign=campaign;
 for(const item of oldSettings){
  const bytes=Buffer.from(item.body),value=JSON.parse(bytes.toString('utf8'));
  const refs=oldPlan.stages[item.stage]?.settings;assert(refs,'unknown stage');
  assert(refs.some(r=>r.sha256===contentHash(bytes)&&r.bytes===bytes.length),'unreviewed settings');
  assert.equal(value.experiment_id,old.campaign);
  if(item.stage==='execution')assert.equal(item.file,`execution-${value.partition_index}.json`);
  else {
   assert.equal(item.file,`${item.stage}.json`);
   assert.equal(bytes.toString('base64'),old.settings[item.stage]);
   assert.equal(contentHash(bytes),old.settings_hashes[item.stage]);
  }
  // Avoid reserializing unchanged numbers/formatting: exactly one quoted ID.
  const pieces=bytes.toString('utf8').split(JSON.stringify(old.campaign));assert.equal(pieces.length,2);
  const body=Buffer.from(pieces.join(JSON.stringify(campaign))),after=JSON.parse(body.toString());
  assert.deepEqual({...after,experiment_id:old.campaign},value,'scientific settings changed');
  const sha256=contentHash(body);
  settings.push({stage:item.stage,file:item.file,key:scientificWorkKeyV2(campaign,old.configuration_hash,item.stage)+'/settings/'+sha256.slice(7),sha256,bytes:body.length,body});
  if(item.stage!=='execution'){scope.settings[item.stage]=body.toString('base64');scope.settings_hashes[item.stage]=sha256;}
 }
 const encoded=encodeValidatorScopeV2(scope);
 return {campaign,oldCampaign:old.campaign,configurationHash:old.configuration_hash,scope,scopeBytes:encoded.bytes,scopeHash:encoded.hash,settings};
}

/** Receipt shape is not proof of an upload. Caller must perform versioned full
 * byte/hash readback and persist evidence before calling this binder. */
export function bindRenewedLaunchPlanV2(oldPlan:LaunchPlanV2,prepared:ReturnType<typeof prepareScientificCampaignRenewalV2>,
 receipts:{key:string;version_id:string;sha256:string;bytes:number}[]):LaunchPlanV2 {
 assert.equal(oldPlan.campaignId,prepared.oldCampaign);assert.equal(receipts.length,7);
 assert.equal(new Set(receipts.map(r=>r.key)).size,7,'duplicate receipt');
 const plan=structuredClone(oldPlan);plan.campaignId=prepared.campaign;
 for(const [stage,s]of Object.entries(plan.stages))s.settings=prepared.settings.filter(i=>i.stage===stage).map(item=>{
  const r=receipts.find(r=>r.key===item.key);assert(r,'missing publication receipt');
  assert.equal(r.sha256,item.sha256);assert.equal(r.bytes,item.bytes);
  assert(r.version_id&&!['null','PENDING','UNPUBLISHED'].includes(r.version_id),'unpublished settings');
  assert(!oldPlan.stages[item.stage].settings.some(old=>old.version_id===r.version_id),'old version on new key');
  return {...r};
 });
 return parseLaunchPlanV2(Buffer.from(JSON.stringify(plan)));
}
