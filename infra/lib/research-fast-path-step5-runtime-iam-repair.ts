import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';
import type {RenewalSettingV2} from './scientific-campaign-renewal-v2.js';

type PolicyDocument={Version:string;Statement:any[]};

export interface CampaignPolicyRepairInput {
 accountId:string;
 sourceCampaign:string;
 targetCampaign:string;
 sourceAdaptiveCampaign:string;
 targetAdaptiveCampaign:string;
 configurationHash:string;
 targetConfigurationHash?:string;
 sourceMonth?:string;
 targetMonth?:string;
 permissionDeadlineUtc?:string;
 allowUnchangedPermissionDeadline?:boolean;
 compactOperatorReadScope?:boolean;
 requireStableDiagnosticReadScope?:boolean;
 policies:Record<string,PolicyDocument>;
 sourcePlan:LaunchPlanV2;
 targetSettings:RenewalSettingV2[];
}

export interface CampaignPolicyRepair {
 policies:Record<string,{before:PolicyDocument;after:PolicyDocument}>;
 limits:{maximumDeletes:number;maximumCreates:number;automaticRetries:false};
}

const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
 'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const clone=<T>(value:T):T=>structuredClone(value);
const compactLength=(value:unknown)=>JSON.stringify(value).replace(/\s/g,'').length;
const statement=(document:PolicyDocument,sid:string)=>{
 const rows=document.Statement.filter(row=>row.Sid===sid);
 assert.equal(rows.length,1,`policy statement mismatch: ${sid}`);
 return rows[0];
};
const resources=(row:any)=>typeof row.Resource==='string'?[row.Resource]:row.Resource;
const exactKeys=(campaign:string)=>['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#',
 'SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#'].map(prefix=>prefix+campaign);
const replaceExactCampaign=(value:string,source:string,target:string)=>{
 assert(value.includes(source),`source campaign absent: ${value}`);
 return value.split(source).join(target);
};
const assertPolicy=(document:PolicyDocument)=>{
 assert.equal(document.Version,'2012-10-17');assert(Array.isArray(document.Statement)&&document.Statement.length>0);
 assert(compactLength(document)<=6144,'managed policy exceeds 6144 non-whitespace characters');
};

/** The rollover source is the currently scoped policy, not the timestamp in
 * the campaign identity. Read and reservation authority must agree. */
export function campaignOperatorLedgerMonth(document:PolicyDocument):string{
 const months=['ReadExactCampaignAndSeptemberLedger','ReserveSeptemberOnlyBeforeWindowCloses'].map(sid=>{
  const keys=statement(document,sid).Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
  assert(Array.isArray(keys),'exact operator ledger keys required');
  const scoped=keys.filter((key:unknown)=>typeof key==='string'&&key.startsWith('MONTH#'));
  assert.equal(scoped.length,1,'one exact month required per operator ledger statement');
  assert.match(scoped[0],/^MONTH#\d{4}-(?:0[1-9]|1[0-2])$/,'invalid operator ledger month');
  return scoped[0].slice(6);
 });
 assert.equal(months[0],months[1],'operator read and reservation months differ');
 return months[0];
}

/**
 * Pure projection for the second technical E2E identity. It changes only
 * campaign-scoped resources/conditions in the four existing managed policies.
 * It does not create a policy, attach a role, call AWS or authorize execution.
 */
export function buildResearchFastPathStep5CampaignPolicyRepair(input:CampaignPolicyRepairInput):CampaignPolicyRepair{
 assert.match(input.accountId,/^\d{12}$/);assert.match(input.sourceCampaign,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);
 assert.match(input.targetCampaign,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert.notEqual(input.sourceCampaign,input.targetCampaign);
 assert.match(input.sourceAdaptiveCampaign,/^adaptive-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);
 assert.match(input.targetAdaptiveCampaign,/^adaptive-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);
 assert.match(input.configurationHash,/^sha256:[0-9a-f]{64}$/);
 const targetConfigurationHash=input.targetConfigurationHash??input.configurationHash;
 assert.match(targetConfigurationHash,/^sha256:[0-9a-f]{64}$/);
 if(input.sourceMonth||input.targetMonth){assert.match(input.sourceMonth??'',/^\d{4}-\d{2}$/);assert.match(input.targetMonth??'',/^\d{4}-\d{2}$/);}
 if(input.permissionDeadlineUtc)assert.equal(new Date(input.permissionDeadlineUtc).toISOString(),input.permissionDeadlineUtc);
 assert.deepEqual(Object.keys(input.policies).sort(),[...names].sort(),'exact four-policy set required');
 assert.equal(input.sourcePlan.campaignId,input.sourceCampaign);assert.equal(input.sourcePlan.configurationHash,input.configurationHash);
 assert.equal(input.targetSettings.length,7);assert.equal(new Set(input.targetSettings.map(row=>row.key)).size,7);
 for(const row of input.targetSettings){assert(row.key.includes(`/${input.targetCampaign}/${targetConfigurationHash.slice(7)}/`));assert.equal(contentHash(row.body),row.sha256);assert.equal(row.body.length,row.bytes);}

 const operatorBefore=clone(input.policies.AdaptiveRhoScientificCampaignOperatorDev),operatorAfter=clone(operatorBefore);
 const read=statement(operatorAfter,'ReadExactCampaignAndSeptemberLedger'),readKeys=read.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
 assert(Array.isArray(readKeys));assert(exactKeys(input.sourceCampaign).every(key=>readKeys.includes(key)),'source campaign read scope missing');
 assert(exactKeys(input.targetCampaign).every(key=>!readKeys.includes(key)),'target campaign already present');
 read.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=input.compactOperatorReadScope
  ?readKeys.map((key:string)=>exactKeys(input.sourceCampaign).includes(key)
   ?exactKeys(input.targetCampaign)[exactKeys(input.sourceCampaign).indexOf(key)]:key)
  :[...readKeys,...exactKeys(input.targetCampaign)];
 for(const sid of ['WriteExactCampaignForRegistrationAndCancellation','CreateOnlyExactCampaignAdmissionAndGrantsBeforeWindowCloses']){
  const row=statement(operatorAfter,sid),keys=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
  assert(Array.isArray(keys)&&keys.some((key:string)=>key.endsWith(input.sourceCampaign)),`source mutation scope missing: ${sid}`);
  assert(keys.every((key:string)=>!key.endsWith(input.targetCampaign)),`target mutation scope already present: ${sid}`);
  row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=keys.map((key:string)=>key.endsWith(input.sourceCampaign)
   ?key.slice(0,-input.sourceCampaign.length)+input.targetCampaign:key);
 }
 for(const row of operatorAfter.Statement.filter(row=>['WriteExactCampaignForRegistrationAndCancellation','CreateOnlyExactCampaignAdmissionAndGrantsBeforeWindowCloses'].includes(row.Sid)))
  assert(!JSON.stringify(row).includes(input.sourceCampaign),'historical campaign retained in mutation scope');
 if(input.sourceMonth&&input.targetMonth&&input.sourceMonth!==input.targetMonth){
  const sourceKey=`MONTH#${input.sourceMonth}`,targetKey=`MONTH#${input.targetMonth}`;
  for(const sid of ['ReadExactCampaignAndSeptemberLedger','ReserveSeptemberOnlyBeforeWindowCloses']){
   const row=statement(operatorAfter,sid),keys=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
   assert(Array.isArray(keys)&&keys.filter((key:string)=>key===sourceKey).length===1,`source month scope missing: ${sid}`);
   assert(!keys.includes(targetKey),`target month scope already present: ${sid}`);
   row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=keys.map((key:string)=>key===sourceKey?targetKey:key);
  }
 }
 if(input.sourceMonth&&input.targetMonth&&input.sourceMonth===input.targetMonth){
  const key=`MONTH#${input.sourceMonth}`;
  for(const sid of ['ReadExactCampaignAndSeptemberLedger','ReserveSeptemberOnlyBeforeWindowCloses']){
   const row=statement(operatorAfter,sid),keys=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
   assert(Array.isArray(keys)&&keys.filter((value:string)=>value===key).length===1,`same-month scope missing: ${sid}`);
  }
 }
 if(input.permissionDeadlineUtc){
  for(const sid of ['CreateOnlyExactCampaignAdmissionAndGrantsBeforeWindowCloses','ReserveSeptemberOnlyBeforeWindowCloses',
   'StartOnlyScientificParentBeforeWindowCloses','RepairExactOrphanGlobalCapacityBeforeWindowCloses']){
   const row=statement(operatorAfter,sid),condition=row.Condition?.DateLessThan;
   assert(condition&&typeof condition['aws:CurrentTime']==='string',`deadline condition missing: ${sid}`);
   const beforeDeadline=new Date(condition['aws:CurrentTime']).getTime(),afterDeadline=new Date(input.permissionDeadlineUtc).getTime();
   assert(input.allowUnchangedPermissionDeadline?beforeDeadline<=afterDeadline:beforeDeadline<afterDeadline,
    `deadline is not a renewal: ${sid}`);
   condition['aws:CurrentTime']=input.permissionDeadlineUtc;
  }
 }
 const fenceBefore=statement(operatorBefore,'CheckExactCampaignTransactionFences'),fenceAfter=statement(operatorAfter,'CheckExactCampaignTransactionFences');
 assert.deepEqual(fenceBefore,{Sid:'CheckExactCampaignTransactionFences',Effect:'Allow',Action:'dynamodb:ConditionCheckItem',
  Resource:`arn:aws:dynamodb:us-east-1:${input.accountId}:table/adaptive-rho-dev-control-metadata`,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},
  'transaction fence must remain the exact table/region read-only condition check');
 assert.deepEqual(fenceAfter,fenceBefore,'transaction fence changed during campaign renewal');

 const resultBefore=clone(input.policies.AdaptiveRhoPlatformCampaignRenewalReadOnly),resultAfter=clone(resultBefore);
 if(input.requireStableDiagnosticReadScope){
  const expected={Sid:'ReadOnlyNewRenewalCampaignAndAdmission',Effect:'Allow',Action:'dynamodb:GetItem',
   Resource:`arn:aws:dynamodb:us-east-1:${input.accountId}:table/adaptive-rho-dev-control-metadata`,Condition:{
    StringEquals:{'aws:RequestedRegion':'us-east-1'},'ForAllValues:StringLike':{'dynamodb:LeadingKeys':[
     'SCIENTIFIC_CAMPAIGN#v2-adaptive-e2e-*','ADMISSION#v2-adaptive-e2e-*',
     'SCIENTIFIC_VALIDATOR_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_OBSERVER_GRANT#v2-adaptive-e2e-*',
     'SCIENTIFIC_LAUNCH_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_UPSTREAM_RUNTIME#v2-adaptive-e2e-*',
    ]},Null:{'dynamodb:LeadingKeys':'false'}}};
  assert.deepEqual(statement(resultBefore,'ReadOnlyNewRenewalCampaignAndAdmission'),expected,
   'stable technical campaign diagnostic read scope missing');
 }
 const result=statement(resultAfter,'ReadOnlyObserverRepairedRunResultVersions'),resultResources=resources(result);
 assert.equal(result.Action,'s3:GetObjectVersion');assert.equal(resultResources.length,12);
 assert(resultResources.every((resource:string)=>resource.includes(input.sourceCampaign)),'result path source mismatch');
 result.Resource=resultResources.map((resource:string)=>replaceExactCampaign(resource,input.sourceCampaign,input.targetCampaign)
  .split(input.configurationHash.slice(7)).join(targetConfigurationHash.slice(7)));

 const publicationBefore=clone(input.policies.AdaptiveRhoPlatformCampaignRenewalPublication),publicationAfter=clone(publicationBefore);
 const releaseRead=statement(publicationAfter,'ReadOnlyAdaptiveReleaseObjects'),releaseWrite=statement(publicationAfter,'InsertOnlyAdaptiveReleaseObjects'),
  routing=statement(publicationAfter,'InsertOnlyAdaptiveUpstreamRoutingRow');
 assert(Array.isArray(resources(releaseRead)));assert(Array.isArray(resources(releaseWrite)));
 assert.deepEqual(releaseWrite.Condition?.StringEquals?.['s3:if-none-match'],'*');
 const targetPlan=`arn:aws:s3:::adaptive-rho-dev-artifacts-${input.accountId}-us-east-1/scientific-v2/launch-plans/${input.targetCampaign}/*`;
 const targetCapsule=`arn:aws:s3:::adaptive-rho-dev-artifacts-${input.accountId}-us-east-1/adaptive-launch/${input.targetCampaign}/*.json`;
 const releaseReadRows=resources(releaseRead),sourceReadRows=releaseReadRows.filter((resource:string)=>resource.includes(`/${input.sourceCampaign}/`));
 assert.equal(sourceReadRows.length,2,'expected launch-plan and capsule source read scopes');
 assert(!releaseReadRows.includes(targetPlan)&&!releaseReadRows.includes(targetCapsule),'target publication read scope already present');
 releaseRead.Resource=releaseReadRows.map((resource:string)=>resource.includes(`/scientific-v2/launch-plans/${input.sourceCampaign}/`)?targetPlan:
  resource.includes(`/adaptive-launch/${input.sourceCampaign}/`)?targetCapsule:resource);
 const targetSettingArns=input.targetSettings.map(row=>`arn:aws:s3:::adaptive-rho-dev-artifacts-${input.accountId}-us-east-1/${row.key}`);
 const sourceWriteRows=resources(releaseWrite).filter((resource:string)=>resource.includes(`/${input.sourceCampaign}/`));
 assert.equal(sourceWriteRows.length,9,'expected seven settings plus launch plan/capsule source write scopes');
 // This is a campaign renewal policy, not an archival writer. Drop all prior
 // campaign PutObject scopes and keep only the exact new immutable targets.
 releaseWrite.Resource=[...targetSettingArns,targetPlan,targetCapsule];
 const routingKeys=routing.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
 assert.deepEqual(routingKeys,[`SCIENTIFIC_UPSTREAM_RUNTIME#${input.sourceCampaign}`]);
 routing.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=[`SCIENTIFIC_UPSTREAM_RUNTIME#${input.targetCampaign}`];
 const historicalRead=publicationAfter.Statement.filter(row=>row.Sid==='ReadExactHistoricalSettingsVersionsForResearchFastPath');
 assert(historicalRead.length<=1,'historical settings read statement is ambiguous');
 publicationAfter.Statement=publicationAfter.Statement.filter(row=>row.Sid!=='ReadExactHistoricalSettingsVersionsForResearchFastPath');

 const baselineBefore=clone(input.policies.AdaptiveRhoPlatformAdaptiveBaselineReadOnly),baselineAfter=clone(baselineBefore);
 for(const sid of ['InspectOnlyApprovedAdaptiveAcceptanceCampaignNames','InspectAdaptiveReleaseControlRows']){
  const row=statement(baselineAfter,sid),keys=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];assert(Array.isArray(keys));
  assert(keys.some((key:string)=>key.includes(input.sourceCampaign)),`source scientific key missing: ${sid}`);
  row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=keys.map((key:string)=>key
   .split(input.sourceCampaign).join(input.targetCampaign).split(input.sourceAdaptiveCampaign).join(input.targetAdaptiveCampaign));
 }
 const copied=statement(baselineAfter,'ReadOnlyCopiedTechnicalSettingsVersions');
 assert.equal(copied.Action,'s3:GetObjectVersion');assert.equal(typeof copied.Resource,'string');
 copied.Resource=replaceExactCampaign(copied.Resource,input.sourceCampaign,input.targetCampaign)
  .split(input.configurationHash.slice(7)).join(targetConfigurationHash.slice(7));

 const pairs:CampaignPolicyRepair['policies']={
  AdaptiveRhoScientificCampaignOperatorDev:{before:operatorBefore,after:operatorAfter},
  AdaptiveRhoPlatformCampaignRenewalReadOnly:{before:resultBefore,after:resultAfter},
  AdaptiveRhoPlatformCampaignRenewalPublication:{before:publicationBefore,after:publicationAfter},
  AdaptiveRhoPlatformAdaptiveBaselineReadOnly:{before:baselineBefore,after:baselineAfter},
 };
 for(const [name,pair] of Object.entries(pairs)){
  assertPolicy(pair.before);
  assert(compactLength(pair.after)<=6144,`${name} exceeds 6144 non-whitespace characters`);
  assert.notDeepEqual(pair.before,pair.after);
 }
 return{policies:pairs,limits:{maximumDeletes:4,maximumCreates:4,automaticRetries:false}};
}

/** Add only the ECS list operation missing from the paid-run workload gate. */
export function buildResearchFastPathWorkloadReadPolicyRepair(input:{accountId:string;before:PolicyDocument}){
 assert.match(input.accountId,/^\d{12}$/);assertPolicy(input.before);const after=clone(input.before);
 assert(!after.Statement.some(row=>row.Sid==='ListOnlyResearchFastPathTasks'),
  'workload read repair already present');
 after.Statement.push({Sid:'ListOnlyResearchFastPathTasks',Effect:'Allow',Action:'ecs:ListTasks',Resource:'*',Condition:{
  StringEquals:{'aws:RequestedRegion':'us-east-1'},ArnEquals:{'ecs:cluster':`arn:aws:ecs:us-east-1:${input.accountId}:cluster/adaptive-rho-dev`}}});
 assertPolicy(after);return{before:clone(input.before),after};
}
