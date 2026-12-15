import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {prepareNamedScientificCampaignRenewalV2} from './scientific-campaign-renewal-v2.js';
import type {ScientificStageV2} from './scientific-work-contract-v2.js';

export const previousTechnicalE2eCampaign='v2-adaptive-acceptance-20260917';
export const nextTechnicalE2eCampaign='v2-adaptive-e2e-20261009125600';
export const nextResearchCampaign='v2-adaptive-research-20261009';
export const previousAdaptiveCampaign='adaptive-acceptance-20260917';
export const nextAdaptiveCampaign='adaptive-e2e-20261009125600';
export const technicalE2eConfigurationHash='sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e';

type PolicyDocument={Version:string;Statement:any[]};
export interface StageOneSettingPublication {stage:ScientificStageV2;file:string;sourceBucket:string;sourceKey:string;sourceVersionId:string;
 sourceSha256:string;sourceBytes:number;targetBucket:string;targetKey:string;targetSha256:string;targetBytes:number;
 targetBodyBase64:string;}
export interface NewCampaignIamStageOne {
 policies:Record<string,{before:PolicyDocument;after:PolicyDocument}>;
 settings:StageOneSettingPublication[];
 newValidatorScopeHash:string;
 limits:{maximumIamWrites:number;maximumSettingsWrites:number;automaticRetries:false};
 finalLaunchPlanDeferred:true;
}

const clone=<T>(value:T):T=>structuredClone(value);
const statement=(document:PolicyDocument,sid:string)=>{
 const rows=document.Statement.filter(row=>row.Sid===sid);assert.equal(rows.length,1,`policy statement mismatch: ${sid}`);return rows[0];
};
const replaceString=(value:string,from:string,to:string)=>value.split(from).join(to);
/** The frozen policy snapshot uses the account marker only inside Resource ARN
 * fields. Never rewrite an unrelated Sid, Action or Condition by recursion. */
function bindResourceAccount(document:PolicyDocument,accountId:string):PolicyDocument{
 const bound=clone(document);
 for(const row of bound.Statement){
  assert(typeof row.Sid==='string'&&row.Resource!==undefined,'policy statement identity/resource required');
  const resources=typeof row.Resource==='string'?[row.Resource]:row.Resource;
  assert(Array.isArray(resources)&&resources.every((resource:unknown)=>typeof resource==='string'),'resource ARN list required');
  const next=resources.map((resource:string)=>{
   if(resource.includes('<ACCOUNT_ID>'))assert(resource.startsWith('arn:aws:'),'account marker outside ARN');
   return replaceString(resource,'<ACCOUNT_ID>',accountId);
  });
  row.Resource=typeof row.Resource==='string'?next[0]:next;
 }
 assert(!JSON.stringify(bound).includes('<ACCOUNT_ID>'),'account marker outside Resource');
 return bound;
}
const compactLength=(value:unknown)=>JSON.stringify(value).replace(/\s/g,'').length;
const assertPolicy=(value:any)=>{
 assert(value&&value.Version==='2012-10-17'&&Array.isArray(value.Statement)&&value.Statement.length>0,'invalid policy document');
 assert(compactLength(value)<=6144,'managed policy exceeds 6144 non-whitespace characters');
};

export function buildNewCampaignIamStageOne(input:{accountId:string;policies:Record<string,PolicyDocument>;launchPlanBytes:Uint8Array;
 oldScopeBytes:Uint8Array;expectedOldScopeHash:string;oldSettings:{stage:ScientificStageV2;file:string;body:Uint8Array}[]}):NewCampaignIamStageOne{
 assert.match(input.accountId,/^\d{12}$/,'exact AWS account binding required');
 const required=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
  'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
 assert.deepEqual(Object.keys(input.policies).sort(),required.sort(),'exact four-policy set required');
 const boundPolicies=Object.fromEntries(Object.entries(input.policies).map(([name,document])=>{
  const bound=bindResourceAccount(document,input.accountId);return[name,bound];
 }));
 for(const document of Object.values(boundPolicies))assertPolicy(document);
 const plan=parseLaunchPlanV2(input.launchPlanBytes);assert.equal(plan.campaignId,previousTechnicalE2eCampaign);
 assert.equal(plan.configurationHash,technicalE2eConfigurationHash);
 const prepared=prepareNamedScientificCampaignRenewalV2(input.oldScopeBytes,input.expectedOldScopeHash,
  plan,input.oldSettings,nextTechnicalE2eCampaign);
 const settings:StageOneSettingPublication[]=[];
 for(const item of input.oldSettings){
  const stage=item.stage,ref=plan.stages[stage].settings.find(x=>x.sha256===contentHash(item.body));
  assert(ref,`missing exact source setting: ${item.file}`);
  assert.equal(ref.key,`jobs/v2/${stage}/${previousTechnicalE2eCampaign}/${technicalE2eConfigurationHash.slice(7)}/settings/${ref.sha256.slice(7)}`);
  const target=prepared.settings.find(x=>x.file===item.file&&x.stage===stage);assert(target);
  const bucket=`adaptive-rho-dev-artifacts-${input.accountId}-us-east-1`;
  settings.push({stage,file:item.file,sourceBucket:bucket,sourceKey:ref.key,sourceVersionId:ref.version_id,
   sourceSha256:ref.sha256,sourceBytes:ref.bytes,targetBucket:bucket,targetKey:target.key,targetSha256:target.sha256,
   targetBytes:target.bytes,targetBodyBase64:Buffer.from(target.body).toString('base64')});
 }
 assert.equal(settings.length,7);assert.equal(new Set(settings.map(row=>row.targetKey)).size,7);

 const operatorBefore=boundPolicies.AdaptiveRhoScientificCampaignOperatorDev,operatorAfter=clone(operatorBefore);
 const campaignKey=(prefix:string)=>prefix+previousTechnicalE2eCampaign;
 const expectedOperatorKeys:Record<string,string[]>={
  ReadExactCampaignAndSeptemberLedger:['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#'].map(campaignKey).concat('MONTH#2026-10'),
  WriteExactCampaignForRegistrationAndCancellation:[campaignKey('SCIENTIFIC_CAMPAIGN#')],
  CreateOnlyExactCampaignAdmissionAndGrantsBeforeWindowCloses:['ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#'].map(campaignKey),
  CheckExactCampaignTransactionFences:['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#'].map(campaignKey),
 };
 const expandedReadKeys=expectedOperatorKeys.ReadExactCampaignAndSeptemberLedger.concat(
  [nextTechnicalE2eCampaign,nextResearchCampaign].flatMap(campaign=>
   ['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#',
    'SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#'].map(prefix=>prefix+campaign)));
 for(const [sid,expected] of Object.entries(expectedOperatorKeys)){
  const row=statement(operatorAfter,sid),keys=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
  if(sid==='ReadExactCampaignAndSeptemberLedger'&&JSON.stringify(keys)===JSON.stringify(expandedReadKeys))continue;
  assert.deepEqual(keys,expected,`unexpected campaign keys: ${sid}`);
  row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=keys.map((key:string)=>{
   if(key==='MONTH#2026-10')return key;
   assert(key.endsWith(previousTechnicalE2eCampaign),`unexpected campaign key: ${sid}`);
   return key.slice(0,-previousTechnicalE2eCampaign.length)+nextTechnicalE2eCampaign;
  });
 }
 for(const row of operatorAfter.Statement.filter(row=>row.Sid!=='ReadExactCampaignAndSeptemberLedger'))
  assert(!JSON.stringify(row).includes(previousTechnicalE2eCampaign),'historical write scope retained');

 const readBefore=boundPolicies.AdaptiveRhoPlatformCampaignRenewalReadOnly,readAfter=clone(readBefore),resultRead=statement(readAfter,'ReadOnlyObserverRepairedRunResultVersions');
 assert.equal(resultRead.Action,'s3:GetObjectVersion');assert(Array.isArray(resultRead.Resource)&&resultRead.Resource.length===12);
 resultRead.Resource=resultRead.Resource.map((resource:string)=>{assert(resource.includes(previousTechnicalE2eCampaign));return replaceString(resource,previousTechnicalE2eCampaign,nextTechnicalE2eCampaign);});

 const baselineBefore=boundPolicies.AdaptiveRhoPlatformAdaptiveBaselineReadOnly,baselineAfter=clone(baselineBefore);
 for(const sid of ['InspectOnlyApprovedAdaptiveAcceptanceCampaignNames','InspectAdaptiveReleaseControlRows']){
  const row=statement(baselineAfter,sid),condition=row.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];assert(Array.isArray(condition));
  row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=condition.map((key:string)=>replaceString(replaceString(key,previousTechnicalE2eCampaign,nextTechnicalE2eCampaign),previousAdaptiveCampaign,nextAdaptiveCampaign));
 }
 // The seven copied settings need a version-pinned readback. A single
 // campaign+configuration-scoped settings prefix fits the existing managed
 // policy quota; the materializer still checks each exact key/hash/VersionId.
 const settingsReadArn=`arn:aws:s3:::adaptive-rho-dev-artifacts-${input.accountId}-us-east-1/jobs/v2/*/${nextTechnicalE2eCampaign}/${technicalE2eConfigurationHash.slice(7)}/settings/*`;
 baselineAfter.Statement.push({Sid:'ReadOnlyCopiedTechnicalSettingsVersions',Effect:'Allow',Action:'s3:GetObjectVersion',
  Resource:settingsReadArn,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}});

 const publicationBefore=boundPolicies.AdaptiveRhoPlatformCampaignRenewalPublication,publicationAfter=clone(publicationBefore),
  readObjects=statement(publicationAfter,'ReadOnlyAdaptiveReleaseObjects'),putObjects=statement(publicationAfter,'InsertOnlyAdaptiveReleaseObjects'),
  routing=statement(publicationAfter,'InsertOnlyAdaptiveUpstreamRoutingRow');
 assert(Array.isArray(readObjects.Resource)&&Array.isArray(putObjects.Resource));assert.equal(putObjects.Condition?.StringEquals?.['s3:if-none-match'],'*');
 const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${input.accountId}-us-east-1/`;
 const exactSourceResources=settings.map(row=>bucket+row.sourceKey);
 const sourceReadRows=publicationAfter.Statement.filter(row=>row.Sid==='ReadExactHistoricalSettingsVersionsForResearchFastPath');
 assert(sourceReadRows.length<=1,'ambiguous historical source-read statement');
 if(sourceReadRows.length){
  assert.deepEqual(sourceReadRows[0],{Sid:'ReadExactHistoricalSettingsVersionsForResearchFastPath',Effect:'Allow',
   Action:'s3:GetObjectVersion',Resource:exactSourceResources,
   Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},'historical source-read scope drift');
 }
 // The final launch-plan key cannot be known until all seven target VersionIds
 // exist. Keep the publication grant inside the exact next-campaign prefix.
 const nextLaunchPlanPrefix=bucket+`scientific-v2/launch-plans/${nextTechnicalE2eCampaign}/*`;
 const nextCapsulePrefix=bucket+`adaptive-launch/${nextTechnicalE2eCampaign}/*.json`;
 readObjects.Resource=[...readObjects.Resource,...(sourceReadRows.length?[]:exactSourceResources),nextLaunchPlanPrefix,nextCapsulePrefix];
 putObjects.Resource=[...putObjects.Resource,...settings.map(row=>bucket+row.targetKey),nextLaunchPlanPrefix,nextCapsulePrefix];
 const leading=routing.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];assert.deepEqual(leading,[`SCIENTIFIC_UPSTREAM_RUNTIME#${previousTechnicalE2eCampaign}`]);
 routing.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=[`SCIENTIFIC_UPSTREAM_RUNTIME#${nextTechnicalE2eCampaign}`];

 const pairs:NewCampaignIamStageOne['policies']={
  AdaptiveRhoScientificCampaignOperatorDev:{before:clone(operatorBefore),after:operatorAfter},
  AdaptiveRhoPlatformCampaignRenewalReadOnly:{before:clone(readBefore),after:readAfter},
  AdaptiveRhoPlatformCampaignRenewalPublication:{before:clone(publicationBefore),after:publicationAfter},
  AdaptiveRhoPlatformAdaptiveBaselineReadOnly:{before:clone(baselineBefore),after:baselineAfter},
 };
 for(const pair of Object.values(pairs)){assertPolicy(pair.before);assertPolicy(pair.after);assert.notDeepEqual(pair.before,pair.after);assert(!JSON.stringify(pair).includes('<ACCOUNT_ID>'),'unresolved policy account marker');}
 return{policies:pairs,settings,newValidatorScopeHash:prepared.scopeHash,
  limits:{maximumIamWrites:8,maximumSettingsWrites:7,automaticRetries:false},finalLaunchPlanDeferred:true};
}

/** Receipts must already be backed by exact target GetObjectVersion readbacks. */
export function materializeNextLaunchPlanAfterSettings(previousBytes:Uint8Array,settings:StageOneSettingPublication[],
 receipts:{key:string;version_id:string;sha256:string;bytes:number}[]):LaunchPlanV2{
 const previous=parseLaunchPlanV2(previousBytes),next=clone(previous);assert.equal(previous.campaignId,previousTechnicalE2eCampaign);
 assert.equal(settings.length,7);assert.equal(receipts.length,7);
 const keys=settings.map(x=>x.targetKey);assert.equal(new Set(keys).size,7);
 assert.deepEqual(settings.map(x=>x.file).sort(),['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'].sort(),'exact settings file set');
 assert.deepEqual(receipts.map(x=>x.key).sort(),[...keys].sort(),'missing/surplus settings version receipt');
 next.campaignId=nextTechnicalE2eCampaign;
 for(const [stage,stagePlan] of Object.entries(next.stages))stagePlan.settings=stagePlan.settings.map(ref=>{
  const item=settings.find(x=>x.sourceKey===ref.key&&x.stage===stage);assert(item,'unlinked source setting');
  assert.equal(item.sourceSha256,ref.sha256);assert.equal(item.sourceBytes,ref.bytes);
  assert.equal(item.file,stage==='execution'?`execution-${stagePlan.settings.indexOf(ref)}.json`:`${stage}.json`,'wrong settings filename');
  assert.equal(item.targetKey,`jobs/v2/${stage}/${nextTechnicalE2eCampaign}/${previous.configurationHash.slice(7)}/settings/${item.targetSha256.slice(7)}`,'unrelated target key');
  const body=Buffer.from(item.targetBodyBase64,'base64');
  assert.equal(body.toString('base64'),item.targetBodyBase64,'noncanonical target bytes');
  assert.equal(body.length,item.targetBytes,'changed target length');
  assert.equal(contentHash(body),item.targetSha256,'changed target bytes');
  assert.equal(JSON.parse(body.toString('utf8')).experiment_id,nextTechnicalE2eCampaign,'wrong settings campaign');
  const receipt=receipts.find(x=>x.key===item.targetKey);assert(receipt);
  assert.equal(receipt.sha256,item.targetSha256);assert.equal(receipt.bytes,item.targetBytes);
  const version=receipt.version_id;
  assert(typeof version==='string'&&version.length>0&&version!=='null'&&version!==ref.version_id,
   'exact new settings VersionId required');
  return{key:item.targetKey,version_id:version,sha256:item.targetSha256,bytes:item.targetBytes};
 });
 return parseLaunchPlanV2(Buffer.from(JSON.stringify(next)));
}
