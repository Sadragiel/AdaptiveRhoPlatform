/** Pure local materialization of a fresh campaign through the canonical
 * campaign context and the same IAM/routing builders used by production.
 * It performs no AWS calls and grants no execution authority. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {encodeResearchFastPathCampaignContext} from '../lib/research-fast-path-campaign-context.js';
import {qualifyCampaignBindings} from '../lib/research-fast-path-local-qualification.js';
import {assertCampaignBoundValidatorImage,bindResearchFastPathPilotLaunchPlan,prepareResearchFastPathPilotCampaign} from '../lib/research-fast-path-pilot-campaign.js';
import {buildResearchFastPathStep5CampaignPolicyRepair,campaignOperatorLedgerMonth} from '../lib/research-fast-path-step5-runtime-iam-repair.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {scientificWorkerIamV2} from '../lib/scientific-worker-iam-v2.js';
import {scientificCompanionRolePolicyV2} from '../lib/scientific-companion-resources-v2.js';
import {finalizerIamV2} from '../lib/scientific-finalizer-iam-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';

const [targetCampaign,imagePath,sourceRoutingPath,sourcePlanPath,sourcePolicyDir,outRelative,...extra]=process.argv.slice(2);
assert.equal(extra.length,0,'expected target, image, source routing, source plan, source policy directory and output directory');
assert.match(targetCampaign??'',/^v2-adaptive-e2e-[0-9]{14}$/);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
for(const value of [imagePath,sourceRoutingPath,sourcePlanPath,sourcePolicyDir,outRelative])assert(value&&!value.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(value),'repository-relative path required');
const out=resolve(root,outRelative);assert(out.startsWith(root+'\\')&&!existsSync(out));mkdirSync(out,{recursive:true});
const json=(path:string)=>JSON.parse(readFileSync(resolve(root,path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return contentHash(bytes);};
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const increment=(arn:string)=>{const match=/^(.*:)([1-9][0-9]*)$/.exec(arn);assert(match,`qualified ARN required: ${arn}`);return match[1]+(Number(match[2])+1);};

const pilot=resolve(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const basePlan=json('artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json');
const files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const sourceSettings=files.map(file=>({stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,body:readFileSync(join(pilot,'settings',file))})) as any;
const sourceScope=json('artifacts/pre-pilot/20260918-pilot-release-bundle-v4/validator-scope-input.json');
const prepared=prepareResearchFastPathPilotCampaign(sourceSettings,sourceScope,basePlan,targetCampaign);
const settingsOut=join(out,'settings');mkdirSync(settingsOut);
for(const [index,setting] of prepared.settings.entries()){
  const source=sourceSettings[index];assert.equal(source.stage,setting.stage);
  assert.equal(contentHash(setting.body),setting.sha256,'prepared setting bytes/hash mismatch');
  writeFileSync(join(settingsOut,source.file),setting.body,{flag:'wx'});
}
const image=json(imagePath);assertCampaignBoundValidatorImage(prepared,{campaign:image.campaign,configurationHash:image.configurationHash,
  scopeHash:image.scopeHash,scopeSha256:image.scopeSha256,imageDigest:image.imageDigest,baseDigest:image.baseDigest});
const settingReceipts=prepared.settings.map((setting,index)=>({key:setting.key,version_id:`LOCAL_QUALIFICATION_SETTING_${index}`,
  sha256:setting.sha256,bytes:setting.bytes}));
const launchPlan=bindResearchFastPathPilotLaunchPlan(basePlan,prepared,settingReceipts);
const launchBytes=Buffer.from(JSON.stringify(launchPlan)),launchHash=contentHash(launchBytes),launchReceipt={
  key:`scientific-v2/launch-plans/${targetCampaign}/${launchHash.slice(7)}.json`,version:'LOCAL_QUALIFICATION_LAUNCH_PLAN',sha256:launchHash,bytes:launchBytes.length};

const sourceRouting=json(sourceRoutingPath),sourcePlan=json(sourcePlanPath),sourceProfile=sourceRouting.profile,sourceBinding=sourceRouting.binding;
assert.equal(sourcePlan.campaignId,sourceProfile.campaignId);assert.notEqual(sourceProfile.campaignId,targetCampaign);
const validatorArn=increment(sourceProfile.validator.functionArn),finalizerArn=increment(sourceProfile.completion.finalizerArn),
 companionArn=increment(sourceProfile.completion.companionVersionArn),controllerArn=increment(sourceBinding.launch.controllerArn),
 observerArn=increment(sourceBinding.launch.observerPlan.functionArn),dispatcherArn=increment(sourceBinding.dispatcher.dispatcherArn),
 observerWorkflowArn=increment(sourceBinding.launch.observerPlan.workflowVersionArn),launchWorkflowArn=increment(sourceBinding.launch.workflowArn);
const nextProfile={...structuredClone(sourceProfile),campaignId:targetCampaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,
 validator:{functionArn:validatorArn,codeHash:image.imageDigest},completion:{finalizerArn,companionVersionArn:companionArn},plan:launchReceipt};
const now=1_800_000_000,routing=planResearchFastPathRouting(sourceProfile,sourceBinding,nextProfile,
 {controller:controllerArn,observer:observerArn,dispatcher:dispatcherArn,observerWorkflow:observerWorkflowArn,launchWorkflow:launchWorkflowArn},
 {now,deadline:now+57600,rateExpiry:now+61200,rateId:'local-qualification'},true);
const upstream=scientificUpstreamPoliciesV2(routing.profile,routing.binding,launchPlan);

const policyNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const policies=Object.fromEntries(policyNames.map(name=>[name,json(`${sourcePolicyDir}/${name}.before.redacted.json`)]));
const ledgerMonth=new Date().toISOString().slice(0,7);
const sourceMonth=campaignOperatorLedgerMonth(policies.AdaptiveRhoScientificCampaignOperatorDev);
const repair=buildResearchFastPathStep5CampaignPolicyRepair({accountId:account,sourceCampaign:sourceProfile.campaignId,targetCampaign,
 sourceAdaptiveCampaign:sourceProfile.campaignId.slice(3),targetAdaptiveCampaign:targetCampaign.slice(3),configurationHash:sourcePlan.configurationHash,
 targetConfigurationHash:prepared.configurationHash,sourceMonth,targetMonth:ledgerMonth,permissionDeadlineUtc:'2027-01-31T23:59:59.000Z',
 allowUnchangedPermissionDeadline:true,compactOperatorReadScope:true,requireStableDiagnosticReadScope:true,policies,sourcePlan,targetSettings:prepared.settings});

const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1`;
const validator={Version:'2012-10-17',Statement:[{Sid:'ReadVersionedCampaignArtifacts',Effect:'Allow',Action:['s3:GetObjectVersion'],
 Resource:scientificStagesV2.map(stage=>`${bucket}/${scientificWorkKeyV2(targetCampaign,prepared.configurationHash,stage)}/*`)},
 {Sid:'WriteOwnLogs',Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],Resource:`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/scientific-v2/validator:log-stream:*`} ]};
const companion=scientificCompanionRolePolicyV2(account,{campaignId:targetCampaign,configurationHash:prepared.configurationHash,functionArn:finalizerArn}).PolicyDocument;
const iamDocuments:Record<string,unknown>={
 operator:repair.policies.AdaptiveRhoScientificCampaignOperatorDev.after,
 renewalReadOnly:repair.policies.AdaptiveRhoPlatformCampaignRenewalReadOnly.after,
 renewalPublication:repair.policies.AdaptiveRhoPlatformCampaignRenewalPublication.after,
 adaptiveBaselineReadOnly:repair.policies.AdaptiveRhoPlatformAdaptiveBaselineReadOnly.after,
 validator,finalizer:finalizerIamV2(account,targetCampaign,prepared.configurationHash,validatorArn),companion,
 dispatcher:upstream.dispatcher,observer:upstream.observer,observerWorkflow:upstream.observerWorkflow,
 launchWorkflow:upstream.launchWorkflow,controllerA:upstream.controllerParts[0],controllerB:upstream.controllerParts[1],
 ...Object.fromEntries(scientificStagesV2.map(stage=>[`worker-${stage}`,scientificWorkerIamV2(account,targetCampaign,prepared.configurationHash,stage).PolicyDocument])),
};
const context={schemaVersion:'research-fast-path.campaign-context.1',account,region:'us-east-1',environment:'dev',campaignId:targetCampaign,
 adaptiveCampaignId:targetCampaign.slice(3),configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,
 settings:prepared.settings.map((setting,index)=>({stage:setting.stage,key:setting.key,versionId:`LOCAL_QUALIFICATION_SETTING_${index}`,sha256:setting.sha256,bytes:setting.bytes})),
 launchPlan:{key:launchReceipt.key,versionId:launchReceipt.version,sha256:launchReceipt.sha256,bytes:launchReceipt.bytes},routing:{profileHash:hash(routing.profile),bindingHash:hash(routing.binding)},
 runtime:{validatorImage:{digest:image.imageDigest,campaign:targetCampaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,scopeSha256:image.scopeSha256},
  lambdaVersions:{validator:validatorArn,finalizer:finalizerArn,controller:controllerArn,observer:observerArn,dispatcher:dispatcherArn},
  workflowVersions:{companion:companionArn,observer:observerWorkflowArn,launch:launchWorkflowArn,parent:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-v2`},
  taskDefinitions:Object.fromEntries(scientificStagesV2.map(stage=>[stage,launchPlan.stages[stage].taskDefinition]))},
 timing:{permissionDeadlineUtc:'2027-01-31T23:59:59.000Z',maximumServiceWindowSeconds:57600,minimumRemainingBeforePaidMutationSeconds:36000,minimumRemainingBeforeAwsWriteSeconds:1800},
 limits:{combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000,maximumConcurrentWorkers:2,parentWorkflowStarts:1,automaticRetries:false}};
const encoded=encodeResearchFastPathCampaignContext(context);
const qualification=qualifyCampaignBindings({context:encoded.context,launchPlan,validatorScope:prepared.scope,validatorImageManifest:image,
 routingProfile:routing.profile,routingBinding:routing.binding,workflowInput:{experiment_id:targetCampaign,configuration_hash:prepared.configurationHash},iamDocuments});
const hashes={context:save('campaign-context.json',encoded.context),launchPlan:save('launch-plan.json',launchPlan),validatorScope:save('validator-scope.json',prepared.scope),
 routing:save('routing.json',routing),iamMatrix:save('iam-identity-matrix.json',iamDocuments),qualification:save('binding-qualification.json',qualification)};
const manifest={schemaVersion:'research-fast-path.local-qualification-materialization.1',status:'PASS',targetCampaign,sourceCampaign:sourceProfile.campaignId,ledgerMonth,
 configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,validatorImageDigest:image.imageDigest,contextSha256:encoded.sha256,hashes,
 awsCalls:0,awsWrites:0,executionAuthorized:false};
const manifestHash=save('manifest.json',manifest);
console.log(JSON.stringify({status:'PASS',targetCampaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,
 contextSha256:encoded.sha256,manifestHash,output:out,awsCalls:0,awsWrites:0},null,2));
