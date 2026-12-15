import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {scientificStagesV2,type ScientificStageV2} from './scientific-work-contract-v2.js';

const hashPattern=/^sha256:[a-f0-9]{64}$/;
const campaignPattern=/^v2-adaptive-e2e-[0-9]{14}$/;
const adaptiveCampaignPattern=/^adaptive-e2e-[0-9]{14}$/;
const accountPattern=/^[0-9]{12}$/;

export interface QualifiedSettingReference {
  stage:ScientificStageV2;
  key:string;
  versionId:string;
  sha256:string;
  bytes:number;
}
export interface QualifiedRuntimeIdentity {
  validatorImage:{digest:string;campaign:string;configurationHash:string;scopeHash:string;scopeSha256:string};
  lambdaVersions:Record<'validator'|'finalizer'|'controller'|'observer'|'dispatcher',string>;
  workflowVersions:Record<'companion'|'observer'|'launch'|'parent',string>;
  taskDefinitions:Record<ScientificStageV2,string>;
}
export interface ResearchFastPathCampaignContext {
  schemaVersion:'research-fast-path.campaign-context.1'|'research-fast-path.campaign-context.2';
  account:string;
  region:'us-east-1';
  environment:'dev';
  campaignId:string;
  adaptiveCampaignId:string;
  configurationHash:string;
  scopeHash:string;
  settings:QualifiedSettingReference[];
  launchPlan:{key:string;versionId:string;sha256:string;bytes:number};
  routing:{profileHash:string;bindingHash:string};
  runtime:QualifiedRuntimeIdentity;
  timing:{permissionDeadlineUtc:string;maximumServiceWindowSeconds:number;minimumRemainingBeforePaidMutationSeconds:number;minimumRemainingBeforeAwsWriteSeconds:number};
  limits:{combinedReservationMicroUsd:number;adaptiveChildMicroUsd:number;maximumConcurrentWorkers:number;parentWorkflowStarts:1;automaticRetries:false};
  executionBinding?:{
    sharedRateId:string;
    parentRegistrationIdentityHash:string;
    adaptiveLaunchArn:string;
    adaptiveControllerWorkflowArn:string;
    operatorExecutionName:string;
    runtimeWindowSeconds:3600;
    watchdogCalls:64;
  };
}

function exact(value:Record<string,unknown>,keys:string[],label:string){
  assert.deepEqual(Object.keys(value).sort(),[...keys].sort(),`${label} fields`);
}
function hash(value:string,label:string){assert.match(value,hashPattern,label);}
function arn(value:string,pattern:RegExp,label:string){assert.match(value,pattern,label);assert(!/[\r\n]/.test(value),label);}

/** Strict canonical context used by every new production materialization path.
 * Historical source identities are deliberately absent: they belong only in
 * immutable evidence, never in an executable context. */
export function parseResearchFastPathCampaignContext(value:unknown):ResearchFastPathCampaignContext{
  const c=structuredClone(value) as ResearchFastPathCampaignContext;
  assert(c&&typeof c==='object'&&!Array.isArray(c));
  const v2=(c as any).schemaVersion==='research-fast-path.campaign-context.2';
  exact(c as unknown as Record<string,unknown>,v2?['schemaVersion','account','region','environment','campaignId','adaptiveCampaignId','configurationHash','scopeHash','settings','launchPlan','routing','runtime','timing','limits','executionBinding']:['schemaVersion','account','region','environment','campaignId','adaptiveCampaignId','configurationHash','scopeHash','settings','launchPlan','routing','runtime','timing','limits'],'campaign context');
  assert(['research-fast-path.campaign-context.1','research-fast-path.campaign-context.2'].includes(c.schemaVersion));
  assert.match(c.account,accountPattern);assert.equal(c.region,'us-east-1');assert.equal(c.environment,'dev');
  assert.match(c.campaignId,campaignPattern);assert.match(c.adaptiveCampaignId,adaptiveCampaignPattern);
  assert.equal(c.adaptiveCampaignId,c.campaignId.slice(3),'adaptive/scientific campaign pair');
  hash(c.configurationHash,'configuration hash');hash(c.scopeHash,'scope hash');
  assert.equal(c.settings.length,7);assert.equal(new Set(c.settings.map(x=>x.key)).size,7);
  assert.deepEqual([...new Set(c.settings.map(x=>x.stage))].sort(),[...scientificStagesV2].sort());
  assert.equal(c.settings.filter(x=>x.stage==='execution').length,2);
  for(const setting of c.settings){
    exact(setting as unknown as Record<string,unknown>,['stage','key','versionId','sha256','bytes'],'setting');
    assert(scientificStagesV2.includes(setting.stage));hash(setting.sha256,'setting hash');
    assert(setting.key.startsWith(`jobs/v2/${setting.stage}/${c.campaignId}/${c.configurationHash.slice(7)}/settings/`),'setting binding');
    assert(setting.versionId&&!['null','PENDING','UNPUBLISHED'].includes(setting.versionId));
    assert(Number.isSafeInteger(setting.bytes)&&setting.bytes>0&&setting.bytes<=1024*1024);
  }
  exact(c.launchPlan as unknown as Record<string,unknown>,['key','versionId','sha256','bytes'],'launch plan');
  hash(c.launchPlan.sha256,'launch plan hash');
  assert.equal(c.launchPlan.key,`scientific-v2/launch-plans/${c.campaignId}/${c.launchPlan.sha256.slice(7)}.json`);
  assert(c.launchPlan.versionId&&!['null','PENDING','UNPUBLISHED'].includes(c.launchPlan.versionId));
  assert(Number.isSafeInteger(c.launchPlan.bytes)&&c.launchPlan.bytes>0&&c.launchPlan.bytes<=1024*1024);
  exact(c.routing as unknown as Record<string,unknown>,['profileHash','bindingHash'],'routing');
  hash(c.routing.profileHash,'routing profile');hash(c.routing.bindingHash,'routing binding');
  exact(c.runtime as unknown as Record<string,unknown>,['validatorImage','lambdaVersions','workflowVersions','taskDefinitions'],'runtime');
  exact(c.runtime.validatorImage as unknown as Record<string,unknown>,['digest','campaign','configurationHash','scopeHash','scopeSha256'],'validator image');
  assert.equal(c.runtime.validatorImage.campaign,c.campaignId);assert.equal(c.runtime.validatorImage.configurationHash,c.configurationHash);
  assert.equal(c.runtime.validatorImage.scopeHash,c.scopeHash);assert.equal(c.runtime.validatorImage.scopeSha256,c.scopeHash);
  hash(c.runtime.validatorImage.digest,'validator image digest');
  for(const [kind,value] of Object.entries(c.runtime.lambdaVersions))
    arn(value,new RegExp(`^arn:aws:lambda:us-east-1:${c.account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*$`),`${kind} lambda`);
  const workflowNames={companion:'finalizer-companion',observer:'observer',launch:'launch',parent:'v2'} as const;
  for(const [kind,value] of Object.entries(c.runtime.workflowVersions))
    arn(value,new RegExp(`^arn:aws:states:us-east-1:${c.account}:stateMachine:adaptive-rho-dev-scientific-${workflowNames[kind as keyof typeof workflowNames]}(?::[1-9][0-9]*)?$`),`${kind} workflow`);
  for(const stage of scientificStagesV2)
    arn(c.runtime.taskDefinitions[stage],new RegExp(`^arn:aws:ecs:us-east-1:${c.account}:task-definition/adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`),`${stage} task definition`);
  exact(c.timing as unknown as Record<string,unknown>,['permissionDeadlineUtc','maximumServiceWindowSeconds','minimumRemainingBeforePaidMutationSeconds','minimumRemainingBeforeAwsWriteSeconds'],'timing');
  assert(!Number.isNaN(Date.parse(c.timing.permissionDeadlineUtc)));assert.equal(new Date(c.timing.permissionDeadlineUtc).toISOString(),c.timing.permissionDeadlineUtc);
  assert(Number.isSafeInteger(c.timing.maximumServiceWindowSeconds)&&c.timing.maximumServiceWindowSeconds===(v2?3600:57600));
  assert(Number.isSafeInteger(c.timing.minimumRemainingBeforePaidMutationSeconds)&&c.timing.minimumRemainingBeforePaidMutationSeconds===(v2?3000:36000));
  assert(Number.isSafeInteger(c.timing.minimumRemainingBeforeAwsWriteSeconds)&&c.timing.minimumRemainingBeforeAwsWriteSeconds===(v2?300:1800));
  exact(c.limits as unknown as Record<string,unknown>,['combinedReservationMicroUsd','adaptiveChildMicroUsd','maximumConcurrentWorkers','parentWorkflowStarts','automaticRetries'],'limits');
  assert.equal(c.limits.combinedReservationMicroUsd,999440);assert.equal(c.limits.adaptiveChildMicroUsd,167000);
  assert.equal(c.limits.maximumConcurrentWorkers,2);assert.equal(c.limits.parentWorkflowStarts,1);assert.equal(c.limits.automaticRetries,false);
  if(v2){
    const b=c.executionBinding!;
    exact(b as unknown as Record<string,unknown>,['sharedRateId','parentRegistrationIdentityHash','adaptiveLaunchArn','adaptiveControllerWorkflowArn','operatorExecutionName','runtimeWindowSeconds','watchdogCalls'],'execution binding');
    assert.match(b.sharedRateId,/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);hash(b.parentRegistrationIdentityHash,'parent registration identity hash');
    arn(b.adaptiveLaunchArn,new RegExp(`^arn:aws:lambda:us-east-1:${c.account}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*$`),'adaptive launch');
    arn(b.adaptiveControllerWorkflowArn,new RegExp(`^arn:aws:states:us-east-1:${c.account}:stateMachine:adaptive-rho-dev-adaptive-controller:[1-9][0-9]*$`),'adaptive controller workflow');
    assert.match(b.operatorExecutionName,/^[A-Za-z0-9_-]{1,80}$/);assert.equal(b.runtimeWindowSeconds,3600);assert.equal(b.watchdogCalls,64);
  }
  return Object.freeze(c);
}

export function encodeResearchFastPathCampaignContext(value:unknown){
  const context=parseResearchFastPathCampaignContext(value);
  const bytes=Buffer.from(JSON.stringify(context)+'\n');
  return{context,bytes,sha256:contentHash(bytes)};
}
