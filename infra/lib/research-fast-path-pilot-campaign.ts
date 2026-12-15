import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {encodeValidatorScopeV2} from './scientific-validator-scope-config-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {scientificWorkKeyV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {assertPilotReductionCostV2,freezePilotReductionCostV2,pilotTimingProfileSha256V2,type PilotCommissioningCostInputV2} from './pilot-commissioning-cost-v2.js';
import type {ScientificPilotTimingBindingV2} from './scientific-pilot-timing-v2.js';

export interface PilotCampaignSourceSetting {
  stage: ScientificStageV2;
  file: string;
  body: Uint8Array;
}
export interface PreparedPilotCampaignSetting extends PilotCampaignSourceSetting {
  key: string;
  sha256: string;
  bytes: number;
}
export interface PreparedPilotCampaign {
  sourceCampaign: string;
  campaign: string;
  configurationHash: string;
  scope: Record<string,unknown>;
  scopeBytes: Uint8Array;
  scopeHash: string;
  settings: PreparedPilotCampaignSetting[];
  commissioning?: { timing: ScientificPilotTimingBindingV2; shortWorkerSeconds: number };
}
export interface CampaignBoundValidatorImage {
 campaign:string;configurationHash:string;scopeHash:string;scopeSha256:string;
 imageDigest:string;baseDigest:string;
}

const files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const stages=['generation','evaluation','training','selection','execution','reduction'] as const;
const campaignPattern=/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/;
const hashPattern=/^sha256:[a-f0-9]{64}$/;

function replaceCampaign(body:Uint8Array,source:string,target:string){
  const raw=Buffer.from(body).toString('utf8'),needle=JSON.stringify(source),replacement=JSON.stringify(target);
  assert(raw.endsWith('\n'),'pilot setting must retain canonical trailing newline');
  assert(raw.includes(needle),'pilot setting does not contain source campaign');
  const next=Buffer.from(raw.split(needle).join(replacement));
  assert(!next.toString('utf8').includes(needle),'source campaign remains in pilot setting');
  return next;
}
function canonical(value:unknown){return Buffer.from(JSON.stringify(value)+'\n');}

/** Prepare the already reviewed pilot graph for a fresh technical campaign.
 * This is deliberately separate from identity-only legacy renewal: pilot
 * capsule bytes change the configuration hash when the campaign changes.
 * No AWS client, publication, funding or launch authority is present here. */
export function prepareResearchFastPathPilotCampaign(sourceSettings:PilotCampaignSourceSetting[],
 sourceValidatorInput:Record<string,unknown>,basePlan:LaunchPlanV2,campaign:string,
 commissioning?:{cost:PilotCommissioningCostInputV2;validatorSourceHash:string}):PreparedPilotCampaign{
 assert(campaignPattern.test(campaign)&&!/[\r\n]/.test(campaign),'invalid target campaign');
 assert.equal(sourceSettings.length,7);assert.deepEqual(sourceSettings.map(x=>x.file).sort(),[...files].sort());
 assert.deepEqual([...new Set(sourceSettings.map(x=>x.stage))].sort(),[...stages].sort());
 const source=Object.fromEntries(sourceSettings.map(x=>[x.file,Buffer.from(x.body)]));
 const capsule=JSON.parse(source['generation.json'].toString('utf8'));
 assert.equal(capsule.schema_version,'pilot-cloud-capsule.1');assert(campaignPattern.test(capsule.experiment_id));
 assert.match(capsule.profile_hash,hashPattern);assert.equal(capsule.compiled_settings?.schema_version,'pilot-stage-settings.1');
 assert.equal(capsule.compiled_settings?.profile_hash,capsule.profile_hash);assert.equal(capsule.profile?.data_role,'pilot_holdout');
 assert.equal(capsule.profile?.maximum_task_starts,8);assert.equal(capsule.profile?.maximum_concurrent_workers,2);
 for(const file of files.slice(0,4))assert.deepEqual(source[file],source['generation.json'],'four Python stages must share one exact pilot capsule');
 for(const shard of [0,1]){const value=JSON.parse(source[`execution-${shard}.json`].toString('utf8'));
  assert.deepEqual(Object.keys(value).sort(),['capsule','schema_version','shard']);assert.equal(value.schema_version,'pilot-execution-dispatch.1');
  assert.equal(value.shard,shard);assert.deepEqual(value.capsule,capsule);}
 const reduction=JSON.parse(source['reduction.json'].toString('utf8'));
 assert.equal(reduction.schema_version,'pilot-reduction-dispatch.1');assert.deepEqual(reduction.capsule,capsule);
 assert.equal(reduction.cost_estimate?.schema_version,'pilot-cost-estimate.1');assert.equal(reduction.cost_estimate?.billing_verified,false);
 assert.notEqual(campaign,capsule.experiment_id,'consumed pilot campaign cannot be reused');
 assert.equal(sourceValidatorInput.campaign,capsule.experiment_id);assert.equal(sourceValidatorInput.configuration_hash,basePlan.configurationHash);
 assert.equal(basePlan.campaignId,capsule.experiment_id);assert.equal(sourceValidatorInput.policy,'pilot-v1');
 assert.equal(sourceValidatorInput.cloud_execution,true);assert.match(String(sourceValidatorInput.source_hash),hashPattern);
 const prepared=sourceSettings.map(item=>{const body=replaceCampaign(item.body,capsule.experiment_id,campaign),sha256=contentHash(body);
  return{...item,body,key:'',sha256,bytes:body.length};});
 const nextCapsule=Buffer.from(prepared.find(x=>x.file==='generation.json')!.body),capsuleHash=contentHash(nextCapsule);
 let pilotCommissioning:PreparedPilotCampaign['commissioning'];
 let cost:unknown=reduction.cost_estimate;
 if(commissioning){
  const {cost:priced,validatorSourceHash}=structuredClone(commissioning);
  assert.equal(priced.timing.campaign,campaign);
  assert.match(validatorSourceHash,hashPattern);
  assert.equal(capsule.profile.unit_deadline_seconds,priced.timing.unitSeconds);
  cost=freezePilotReductionCostV2(priced,capsule.profile_hash);
  const item=prepared.find(x=>x.stage==='reduction')!;
  const payload=JSON.parse(item.body.toString('utf8'));
  payload.cost_estimate=cost;
  item.body=canonical(payload);item.bytes=item.body.byteLength;item.sha256=contentHash(item.body);
  pilotCommissioning={timing:{version:priced.timingBindingVersion??'14B.pilot-timing.2',timing:priced.timing},shortWorkerSeconds:priced.shortWorkerSeconds};
 }
 const costHash=contentHash(canonical(cost));
 const configurationHash=contentHash(canonical({capsule_sha256:capsuleHash,cost_estimate_sha256:costHash,topology:'pilot-seven-start-two-shard.1'}));
 if(pilotCommissioning)pilotCommissioning.timing.timing.configurationHash=configurationHash;
 for(const item of prepared)item.key=scientificWorkKeyV2(campaign,configurationHash,item.stage)+'/settings/'+item.sha256.slice(7);
 const images=Object.fromEntries(stages.map(stage=>[stage,basePlan.stages[stage].imageDigest]));
 const frozen=Object.fromEntries(prepared.filter(x=>x.stage!=='execution').map(x=>[x.stage,Buffer.from(x.body)]));
 const scope={campaign,configuration_hash:configurationHash,images,
  settings:Object.fromEntries(Object.entries(frozen).map(([stage,body])=>[stage,body.toString('base64')])),
  settings_hashes:Object.fromEntries(Object.entries(frozen).map(([stage,body])=>[stage,contentHash(body)])),
  source_hash:commissioning?.validatorSourceHash??sourceValidatorInput.source_hash,policy:'pilot-v1',cloud_execution:true};
 const encoded=encodeValidatorScopeV2(scope);
 return{sourceCampaign:capsule.experiment_id,campaign,configurationHash,scope,scopeBytes:encoded.bytes,scopeHash:encoded.hash,settings:prepared,...(pilotCommissioning?{commissioning:pilotCommissioning}:{})};
}

/** Bind only exact version-pinned receipts produced by full GetObjectVersion
 * readback. The base runtime/task identities remain unchanged. */
export function bindResearchFastPathPilotLaunchPlan(basePlan:LaunchPlanV2,prepared:PreparedPilotCampaign,
 receipts:{key:string;version_id:string;sha256:string;bytes:number}[]):LaunchPlanV2{
 assert.equal(basePlan.campaignId,prepared.sourceCampaign);assert.equal(receipts.length,7);
 assert.equal(new Set(receipts.map(x=>x.key)).size,7);const plan=structuredClone(basePlan);
 plan.campaignId=prepared.campaign;plan.configurationHash=prepared.configurationHash;
 const reduction=prepared.settings.find(x=>x.stage==='reduction');
 assert(reduction,'missing reduction setting');
 const {capsule,cost_estimate:cost}=JSON.parse(Buffer.from(reduction.body).toString('utf8'));
 assert.equal(cost?.schema_version==='pilot-cost-estimate.2',prepared.commissioning!==undefined,
  'pilot cost and timing must be commissioned together');
 if(prepared.commissioning){
  assertPilotReductionCostV2(cost,prepared.campaign,capsule.profile_hash);
  assert.equal(cost.timing_profile_sha256,pilotTimingProfileSha256V2(prepared.commissioning.timing.timing,prepared.commissioning.timing.version));
  assert.equal(cost.short_worker_seconds,prepared.commissioning.shortWorkerSeconds);
  plan.pilotTiming=structuredClone(prepared.commissioning.timing);
  for(const stage of stages)plan.stages[stage].workerSeconds=stage==='execution'
   ?plan.pilotTiming.timing.workerSeconds:prepared.commissioning.shortWorkerSeconds;
 }
 for(const stage of stages)plan.stages[stage].settings=prepared.settings.filter(x=>x.stage===stage).map(item=>{
  const receipt=receipts.find(x=>x.key===item.key);assert(receipt,'missing exact pilot setting receipt');
  assert.equal(receipt.sha256,item.sha256);assert.equal(receipt.bytes,item.bytes);
  assert(receipt.version_id&&!['null','PENDING','UNPUBLISHED'].includes(receipt.version_id),'unpublished pilot setting');
  return{key:receipt.key,version_id:receipt.version_id,sha256:receipt.sha256,bytes:receipt.bytes};
 });
 return parseLaunchPlanV2(Buffer.from(JSON.stringify(plan)));
}

/** A validator image contains /app/validator-scope.json.  A new campaign scope
 * therefore cannot reuse an older campaign image even when all Python source is
 * unchanged.  Call this before a proposal or deployment may bind Code.ImageUri. */
export function assertCampaignBoundValidatorImage(prepared:PreparedPilotCampaign,
 image:CampaignBoundValidatorImage){
 assert.deepEqual(Object.keys(image).sort(),['baseDigest','campaign','configurationHash','imageDigest','scopeHash','scopeSha256']);
 assert.equal(image.campaign,prepared.campaign,'validator image campaign differs');
 assert.equal(image.configurationHash,prepared.configurationHash,'validator image configuration differs');
 assert.equal(image.scopeHash,prepared.scopeHash,'validator image scope differs');
 assert.equal(image.scopeSha256,contentHash(prepared.scopeBytes),'validator image baked scope bytes differ');
 assert.match(image.imageDigest,hashPattern);assert.match(image.baseDigest,hashPattern);
 assert.notEqual(image.imageDigest,image.baseDigest,'validator image must add the campaign scope layer');
 return Object.freeze({...image});
}
