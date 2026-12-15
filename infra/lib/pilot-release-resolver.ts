/** Pure second-phase resolver for the pilot cutover. It accepts only exact
 * publication readbacks and observed ECS task-definition revisions. It does
 * not publish, deploy, fund, or authorize a launch. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {encodeValidatorScopeV2} from './scientific-validator-scope-config-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {scientificStagesV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {freezePilotReductionCostV2,type PilotCommissioningCostInputV2} from './pilot-commissioning-cost-v2.js';

const digest=/^sha256:[a-f0-9]{64}$/;
export interface PilotPublicationReceipt {key:string;version_id:string;sha256:string;bytes:number}
export interface PilotReleaseImages {python:string;execution:string}
export interface ObservedPilotTasks {generation:string;evaluation:string;training:string;selection:string;execution:string;reduction:string}

export function resolvePilotRelease(input:{manifest:any;scopeInput:any;oldPlan:LaunchPlanV2;
 receipts:PilotPublicationReceipt[];tasks:ObservedPilotTasks;images:PilotReleaseImages;codeRevision:string;
 commissioning?:{input:PilotCommissioningCostInputV2;quoteBytes:Uint8Array}}){
 const i=structuredClone(input),m=i.manifest,s=i.scopeInput;
 parseLaunchPlanV2(Buffer.from(JSON.stringify(i.oldPlan)));
 assert.equal(m.schema_version,i.commissioning?'pilot-release-bundle.2':'pilot-release-bundle.1');
 assert.equal(m.published,false);assert.equal(m.deployed,false);
 assert.equal(m.financial_pass,false);assert.equal(m.launch_authorized,false);assert.equal(m.settings.length,7);
 assert.match(m.campaign,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert.match(m.configuration_hash,digest);
 assert.deepEqual(m.task_starts,{normal:7,maximum_including_reconciliation:8,concurrency:2});
 assert.equal(i.oldPlan.account.match(/^\d{12}$/)?.[0],i.oldPlan.account);assert.match(i.codeRevision,/^[a-f0-9]{40}$/);
 for(const value of Object.values(i.images))assert.match(value as string,digest);assert.notEqual(i.images.python,i.images.execution);
 assert.equal(i.receipts.length,7);assert.equal(new Set(i.receipts.map((r:any)=>r.key)).size,7);
 const receipt=(item:any)=>{const r=i.receipts.find((x:any)=>x.key===item.key);assert(r,'missing settings readback');
  assert.equal(r.sha256,item.sha256);assert.equal(r.bytes,item.bytes);assert(r.version_id&&!['null','PENDING','UNPUBLISHED'].includes(r.version_id));
  return {key:r.key,version_id:r.version_id,sha256:r.sha256,bytes:r.bytes};};
 const refs=m.settings.map(receipt);
 const plan:LaunchPlanV2={version:'14B.launch-plan.1',account:i.oldPlan.account,campaignId:m.campaign,
  configurationHash:m.configuration_hash,network:structuredClone(i.oldPlan.network),stages:{} as LaunchPlanV2['stages']};
 if(i.commissioning){
  const {input:priced,quoteBytes}=i.commissioning, quote=freezePilotReductionCostV2(priced,m.profile_hash);
  assert.equal(priced.timingBindingVersion,'14B.pilot-timing.3','commissioned monitor profile required');
  assert.equal(quote.campaign,m.campaign);
  assert.equal(contentHash(quoteBytes),m.cost_source_sha256);
  assert.deepEqual(JSON.parse(Buffer.from(quoteBytes).toString('utf8')),quote);
  const reduction=Buffer.from(s.settings.reduction,'base64'), capsule=Buffer.from(s.settings.generation,'base64');
  const capsuleHash=contentHash(capsule);
  const readback=m.settings.find((entry:any)=>entry.stage==='reduction');
  assert(readback,'missing commissioned reduction setting');
  assert.equal(contentHash(reduction),readback.sha256);
  assert.equal(reduction.byteLength,readback.bytes);
  assert.equal(s.settings_hashes.reduction,readback.sha256);
  assert.equal(capsuleHash,m.capsule_sha256);
  const reduced=JSON.parse(reduction.toString('utf8'));
  assert.equal(reduced.schema_version,'pilot-reduction-dispatch.1');
  assert.deepEqual(reduced.capsule,JSON.parse(capsule.toString('utf8')));
  assert.equal(reduced.capsule.experiment_id,m.campaign);
  assert.equal(reduced.capsule.profile_hash,m.profile_hash);
  assert.deepEqual(reduced.cost_estimate,quote);
  // Match the Python release builder's canonical ASCII cost and topology.
  const sortedCost=Object.fromEntries(Object.entries(quote).sort(([a],[b])=>a<b?-1:a>b?1:0));
  const costHash=contentHash(Buffer.from(JSON.stringify(sortedCost)+'\n'));
  assert.equal(m.configuration_hash,contentHash(Buffer.from(JSON.stringify({capsule_sha256:capsuleHash,
   cost_estimate_sha256:costHash,topology:'pilot-seven-start-two-shard.1'})+'\n')));
  plan.pilotTiming={version:priced.timingBindingVersion,
   timing:{...priced.timing,configurationHash:m.configuration_hash}};
 }
 for(const stage of scientificStagesV2){const task=i.tasks[stage];
  assert.match(task,new RegExp(`^arn:aws:ecs:us-east-1:${plan.account}:task-definition/adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`));
  const settings=m.settings.filter((x:any)=>x.stage===stage).map((x:any)=>refs[m.settings.indexOf(x)]);
  assert.equal(settings.length,stage==='execution'?2:1);
  plan.stages[stage]={taskDefinition:task,imageDigest:stage==='execution'?i.images.execution:i.images.python,
   codeRevision:i.codeRevision,workerSeconds:plan.pilotTiming&&stage==='execution'
    ?plan.pilotTiming.timing.workerSeconds:i.commissioning?.input.shortWorkerSeconds??120,settings};
 }
 const parsed=parseLaunchPlanV2(Buffer.from(JSON.stringify(plan))),planBytes=Buffer.from(JSON.stringify(parsed)),planHash=contentHash(planBytes);
 assert.equal(s.schema_version,'pilot-validator-scope-input.1');assert.equal(s.campaign,m.campaign);
 assert.equal(s.configuration_hash,m.configuration_hash);assert.equal(s.policy,'pilot-v1');assert.equal(s.cloud_execution,true);
 assert.match(s.source_hash,digest);assert.deepEqual(Object.keys(s.stage_images).sort(),[...scientificStagesV2].sort());
 assert(Object.values(s.stage_images).every(v=>v===null),'scope was already resolved');
 const images=Object.fromEntries(scientificStagesV2.map(stage=>[stage,stage==='execution'?i.images.execution:i.images.python]));
 const scope={campaign:s.campaign,configuration_hash:s.configuration_hash,images,settings:s.settings,
  settings_hashes:s.settings_hashes,source_hash:s.source_hash,policy:s.policy,cloud_execution:s.cloud_execution};
 const encoded=encodeValidatorScopeV2(scope);
 return Object.freeze({plan:parsed,planBytes,planHash,scope,scopeBytes:encoded.bytes,scopeHash:encoded.hash,
  pilotRuntimeMigration:Object.freeze({pythonImageDigest:i.images.python,executionImageDigest:i.images.execution}),
  resolvedStages:Object.freeze([...scientificStagesV2] as ScientificStageV2[]),financialPass:false,launchAuthorized:false,deployAuthorized:false});
}
