/** Read-only AWS reconciliation and immutable local proposal for the resilient
 * pilot-settings recovery. This script has no AWS mutation operation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertCampaignBoundValidatorImage,prepareResearchFastPathPilotCampaign} from '../lib/research-fast-path-pilot-campaign.js';
import {buildResearchFastPathStep5CampaignPolicyRepair} from '../lib/research-fast-path-step5-runtime-iam-repair.js';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1',profile='adaptive-rho-deploy';
assert.match(account,/^\d{12}$/,'RESEARCH_FAST_PATH_ACCOUNT is required');
const workerIamRecovery=process.env.RESEARCH_FAST_PATH_WORKER_IAM_RECOVERY==='1';
const finalizerIamRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_IAM_RECOVERY==='1';
const finalizerRoleRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ROLE_IAM_RECOVERY==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const validatorIamRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_IAM_RECOVERY==='1';
const validatorBindingRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_BINDING_RECOVERY==='1';
const validatorRuntimeRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_RUNTIME_RECOVERY==='1';
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';
assert(proposalAttempt===''||/^[a-z0-9][a-z0-9-]{0,31}$/.test(proposalAttempt),'invalid proposal attempt suffix');
assert([workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length<=1,'select only one recovery mode');
const currentRecovery=workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery;
const sourceCampaign=validatorRuntimeRecovery?'v2-adaptive-e2e-20261106150000':validatorBindingRecovery?'v2-adaptive-e2e-20261106090000':validatorIamRecovery?'v2-adaptive-e2e-20261105160000':observerRaceRecovery?'v2-adaptive-e2e-20261105050000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105030000':finalizerIamRecovery?'v2-adaptive-e2e-20261105120000':workerIamRecovery?'v2-adaptive-e2e-20261103130000':'v2-adaptive-e2e-20261012002000',
 targetCampaign=validatorRuntimeRecovery?'v2-adaptive-e2e-20261106130000':validatorBindingRecovery?'v2-adaptive-e2e-20261106150000':validatorIamRecovery?'v2-adaptive-e2e-20261106090000':observerRaceRecovery?'v2-adaptive-e2e-20261105160000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105050000':finalizerIamRecovery?'v2-adaptive-e2e-20261105030000':workerIamRecovery?'v2-adaptive-e2e-20261105120000':'v2-adaptive-e2e-20261103130000',
 sourceAdaptiveCampaign=validatorRuntimeRecovery?'adaptive-e2e-20261106150000':validatorBindingRecovery?'adaptive-e2e-20261106090000':validatorIamRecovery?'adaptive-e2e-20261105160000':observerRaceRecovery?'adaptive-e2e-20261105050000':finalizerRoleRecovery?'adaptive-e2e-20261105030000':finalizerIamRecovery?'adaptive-e2e-20261105120000':workerIamRecovery?'adaptive-e2e-20261103130000':'adaptive-e2e-20261012002000',
 targetAdaptiveCampaign=validatorRuntimeRecovery?'adaptive-e2e-20261106130000':validatorBindingRecovery?'adaptive-e2e-20261106150000':validatorIamRecovery?'adaptive-e2e-20261106090000':observerRaceRecovery?'adaptive-e2e-20261105160000':finalizerRoleRecovery?'adaptive-e2e-20261105050000':finalizerIamRecovery?'adaptive-e2e-20261105030000':workerIamRecovery?'adaptive-e2e-20261105120000':'adaptive-e2e-20261103130000',
 deadline=currentRecovery?'2027-01-31T23:59:59.000Z':'2026-12-31T23:59:59.000Z',
 approvalId=validatorRuntimeRecovery?'RESEARCH-FAST-PATH-VALIDATOR-RUNTIME-REPAIR-AND-E2E-20261106':validatorBindingRecovery?'RESEARCH-FAST-PATH-VALIDATOR-CONFIGURATION-BINDING-REPAIR-AND-E2E-20261106':validatorIamRecovery?'RESEARCH-FAST-PATH-VALIDATOR-IAM-REPAIR-AND-E2E-20261106':observerRaceRecovery?'RESEARCH-FAST-PATH-OBSERVER-CONCURRENT-LEDGER-REPAIR-AND-E2E-20261105':finalizerRoleRecovery?'RESEARCH-FAST-PATH-FINALIZER-ROLE-IAM-REPAIR-AND-E2E-20261105':finalizerIamRecovery?'RESEARCH-FAST-PATH-FINALIZER-COMPANION-IAM-REPAIR-AND-E2E-20261105':workerIamRecovery?'RESEARCH-FAST-PATH-WORKER-IAM-REPAIR-AND-E2E-20261105':'RESEARCH-FAST-PATH-RESILIENT-PILOT-RECOVERY-20261103',
 base='artifacts/research-fast-path/20261009-simplified-path',out=join(root,base,(validatorRuntimeRecovery?'step5-validator-runtime-recovery-proposal-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-proposal-20261106':validatorIamRecovery?'step5-validator-iam-recovery-proposal-20261106':observerRaceRecovery?'step5-observer-race-recovery-proposal-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-proposal-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-recovery-proposal-20261105':workerIamRecovery?'step5-worker-iam-recovery-proposal-attempt3-20261105':'step5-resilient-pilot-recovery-20261103')+(proposalAttempt?`-${proposalAttempt}`:''));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const readJson=(path:string)=>JSON.parse(readFileSync(join(root,path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const args=(input:string[])=>[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'];
const cli=(input:string[])=>{const raw=execFileSync('aws',args(input),{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,
 stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const attempt=(input:string[])=>{try{return{status:'PASS' as const,value:cli(input)}}catch(error:any){const message=String(error?.stderr??error?.message??error)
 .replaceAll(account,'<ACCOUNT_ID>').replace(/\s+/g,' ').trim().slice(0,1600);return{status:message.includes('AccessDenied')?'ACCESS_DENIED' as const:'ERROR' as const,error:message};}};
const managed=(name:string)=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,
 document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document,
 versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;return{arn,meta,document,versions};};
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return sha(bytes);};

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const stackNames=['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'];
const stacks=Object.fromEntries(stackNames.map(name=>{const row=cli(['cloudformation','describe-stacks','--stack-name',name]).Stacks[0];assert.equal(row.StackStatus,'UPDATE_COMPLETE');return[name,{status:row.StackStatus,lastUpdated:row.LastUpdatedTime??row.CreationTime}];}));
const ecs={running:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,
 pending:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns};
assert.deepEqual(ecs.running,[]);assert.deepEqual(ecs.pending,[]);
const workflowNames=['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'];
const workflows=Object.fromEntries(workflowNames.map(name=>[name,attempt(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','20'])]));
for(const row of Object.values(workflows)){assert.notEqual(row.status,'ERROR');if(row.status==='PASS')assert.deepEqual(row.value.executions,[],'active workflow present');}
const budgets=['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd'].map(name=>cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget);
assert(budgets.every(row=>Number(row.CalculatedSpend.ActualSpend.Amount)<Number(row.BudgetLimit.Amount)),'AWS Budget exceeded');
const ledger=attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'MONTH#2026-11'},sk:{S:'EXECUTION_RESERVATIONS'}}),'--consistent-read']);
assert.notEqual(ledger.status,'ERROR');

const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const live=Object.fromEntries(names.map(name=>[name,managed(name)]));
for(const row of Object.values(live)){assert.equal(row.meta.AttachmentCount,1);assert(row.versions.length>=1&&row.versions.length<=5);}
const pilotRoot='artifacts/pre-pilot/20260918-pilot-release-bundle-v4',resolvedRoot='artifacts/pre-pilot/20260918-pilot-resolved-v2';
const files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'];
const sourceSettings=files.map(file=>({stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,body:readFileSync(join(root,pilotRoot,'settings',file))})) as any;
const basePlan=readJson(`${resolvedRoot}/launch-plan.json`),validatorInput=readJson(`${pilotRoot}/validator-scope-input.json`);
const prepared=prepareResearchFastPathPilotCampaign(sourceSettings,validatorInput,basePlan,targetCampaign);
const sourceMaterialization=validatorRuntimeRecovery?'step5-validator-binding-materialization-20261106':validatorBindingRecovery?'step5-validator-iam-materialization-20261106':validatorIamRecovery?'step5-observer-race-materialization-20261105':(observerRaceRecovery||finalizerRoleRecovery)?'step5-finalizer-role-iam-materialization-20261105':finalizerIamRecovery?'step5-worker-iam-materialization-20261105':workerIamRecovery?'step5-resilient-pilot-materialization-20261103':'step5-log-options-materialization-20261012';
const sourcePlan=readJson(`${base}/${sourceMaterialization}/launch-plan.redacted.json`);
assert.equal(sourcePlan.campaignId,sourceCampaign);
const validatorBindingDiagnostic=validatorBindingRecovery?(()=>{
 const templateResult=cli(['cloudformation','get-template','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--template-stage','Original']);
 const template=typeof templateResult.TemplateBody==='string'?JSON.parse(templateResult.TemplateBody):templateResult.TemplateBody;
 const policies=template.Resources.ScientificV2ValidatorRole.Properties.Policies;
 const policy=policies.find((row:any)=>row.PolicyName==='ReadOnlyScientificValidation')?.PolicyDocument;
 assert(policy,'live validator policy missing');
 const resources=(policy.Statement??[]).flatMap((row:any)=>Array.isArray(row.Resource)?row.Resource:[row.Resource]).filter((row:any)=>typeof row==='string');
 const hashes=[...new Set(resources.flatMap((row:string)=>row.match(/[a-f0-9]{64}/g)??[]))].sort();
 const stale='124e53bf270bff315f74596fff535b0af1d39b1cd710febdf3ba9080d46fe98e';
 const failedTarget='20e421b33b8fcf0576b18866694519604df4d3c01f32ac8d0e33a7e8c353ea4d';
 assert(hashes.includes(stale),'live validator policy no longer contains diagnosed baseline configuration hash');
 assert.equal(sourcePlan.configurationHash,`sha256:${failedTarget}`,'failed campaign launch-plan configuration changed');
 assert(!hashes.includes(failedTarget),'diagnosed mismatch is no longer present');
 return{schemaVersion:'research-fast-path.validator-configuration-binding-diagnostic.1',capturedAt:new Date().toISOString(),failedCampaign:sourceCampaign,
  liveValidatorPolicyHash:contentHash(Buffer.from(JSON.stringify(policy))),liveConfigurationHashes:hashes.map(value=>`sha256:${value}`),
  failedLaunchPlanConfigurationHash:sourcePlan.configurationHash,rootCause:'validator artifact-read policy was bound to the baseline configuration hash instead of the failed campaign launch-plan configuration hash',
  repairInvariant:'future validator policy, launch plan, routing profile, routing launch and workflow input must all equal the new target campaign configuration hash before any AWS write'};
})():undefined;
const repair=buildResearchFastPathStep5CampaignPolicyRepair({accountId:account,sourceCampaign,targetCampaign,sourceAdaptiveCampaign,targetAdaptiveCampaign,
 configurationHash:sourcePlan.configurationHash,targetConfigurationHash:prepared.configurationHash,policies:Object.fromEntries(names.map(name=>[name,live[name].document])),
 sourcePlan,targetSettings:prepared.settings,sourceMonth:currentRecovery?'2026-11':'2026-10',targetMonth:'2026-11',permissionDeadlineUtc:deadline,
 allowUnchangedPermissionDeadline:finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery,
 compactOperatorReadScope:true,requireStableDiagnosticReadScope:validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery});

const validatorImage=validatorRuntimeRecovery?readJson(`${base}/step5-validator-runtime-image-20261106/manifest.json`):undefined;
if(validatorImage)assertCampaignBoundValidatorImage(prepared,{campaign:validatorImage.campaign,configurationHash:validatorImage.configurationHash,
 scopeHash:validatorImage.scopeHash,scopeSha256:validatorImage.scopeSha256,imageDigest:validatorImage.imageDigest,baseDigest:validatorImage.baseDigest});

mkdirSync(out,{recursive:false});
const diagnosticEvidenceHash=validatorRuntimeRecovery
 ?save('validator-runtime-failure-diagnostic.redacted.json',readJson(`${base}/step5-validator-runtime-diagnostic-20261106/diagnostic.redacted.json`))
 :validatorBindingRecovery?save('validator-configuration-binding-diagnostic.redacted.json',validatorBindingDiagnostic):undefined;
const policyArtifacts:Record<string,unknown>={};
for(const [name,pair] of Object.entries(repair.policies))policyArtifacts[name]={beforeSha256:save(`${name}.before.redacted.json`,pair.before),afterSha256:save(`${name}.after.redacted.json`,pair.after),
 defaultVersionId:live[name].meta.DefaultVersionId,versionCount:live[name].versions.length,beforeChars:JSON.stringify(pair.before).replace(/\s/g,'').length,afterChars:JSON.stringify(pair.after).replace(/\s/g,'').length};
const settings=prepared.settings.map(row=>({stage:row.stage,file:row.file,target:{key:row.key,sha256:row.sha256,bytes:row.bytes,bodyBase64:Buffer.from(row.body).toString('base64')}}));
const settingsHash=save('settings-publications.redacted.json',settings),scopeHash=save('validator-scope.redacted.json',prepared.scope),basePlanHash=save('base-pilot-launch-plan.redacted.json',basePlan);
const targetReads=Object.fromEntries(['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#'].map(prefix=>[prefix,
 attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+targetCampaign},sk:{S:prefix.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE'}}),'--consistent-read'])]));
for(const row of Object.values(targetReads)){assert.notEqual(row.status,'ERROR');if(row.status==='PASS')assert.equal(row.value.Item,undefined,'target identity already exists');}
const preflight={schemaVersion:'research-fast-path.resilient-pilot-preflight.1',capturedAt:new Date().toISOString(),identity:{role:'AdaptiveRhoPlatformDeploymentRole'},stacks,ecs,workflows,budgets,ledger,targetReads,
 policies:Object.fromEntries(names.map(name=>[name,{defaultVersionId:live[name].meta.DefaultVersionId,versionCount:live[name].versions.length,attachmentCount:live[name].meta.AttachmentCount}])),result:'PASS'};
const preflightHash=save('preflight.redacted.json',preflight);
const workerRoleReadback=currentRecovery?Object.fromEntries(['generation','evaluation','training','selection','execution','reduction'].map(stage=>{
 const roleName=`adaptive-rho-dev-scientific-${stage}-v2`;
 const role=cli(['iam','get-role','--role-name',roleName]).Role;
 const document=cli(['iam','get-role-policy','--role-name',roleName,'--policy-name','ScientificCampaignStageOnly']).PolicyDocument;
 const text=JSON.stringify(document),campaignBindings=[...new Set(text.match(/v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}/g)??[])];
 assert.equal(role.RoleName,roleName);assert(campaignBindings.length>0,`worker role campaign binding missing: ${stage}`);
 assert(!campaignBindings.includes(targetCampaign),`worker role already contains target campaign: ${stage}`);
 return[stage,{roleArn:role.Arn,campaignBindings,documentHash:contentHash(Buffer.from(text)),document}];
})):undefined;
const workerRoleReadbackHash=currentRecovery?save('worker-role-readback.redacted.json',workerRoleReadback):undefined;
const companionRoleReadback=(finalizerIamRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?(()=>{const roleName='adaptive-rho-dev-scientific-finalizer-companion',policyName='ReserveAndInvokePinnedFinalizer';
 const role=cli(['iam','get-role','--role-name',roleName]).Role,document=cli(['iam','get-role-policy','--role-name',roleName,'--policy-name',policyName]).PolicyDocument;
 return{roleArn:role.Arn,policyName,document,documentHash:contentHash(Buffer.from(JSON.stringify(document)))};})():undefined;
const companionRoleReadbackHash=(finalizerIamRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?save('finalizer-companion-role-readback.redacted.json',companionRoleReadback):undefined;
const finalizerRoleReadback=(finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?(()=>{const roleName='adaptive-rho-dev-scientific-finalizer',policyName='ScientificFinalizationOnly';
 const role=cli(['iam','get-role','--role-name',roleName]).Role,document=cli(['iam','get-role-policy','--role-name',roleName,'--policy-name',policyName]).PolicyDocument;
 return{roleArn:role.Arn,policyName,document,documentHash:contentHash(Buffer.from(JSON.stringify(document)))};})():undefined;
const finalizerRoleReadbackHash=(finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?save('finalizer-role-readback.redacted.json',finalizerRoleReadback):undefined;
const sourcePaths=['plan/RESEARCH_FAST_PATH_RESILIENT_CONTINUATION_PROMPT.md','infra/lib/research-fast-path-pilot-campaign.ts','infra/test/research-fast-path-pilot-campaign.test.ts','infra/lib/research-fast-path-step5-runtime-iam-repair.ts','infra/test/research-fast-path-step5-runtime-iam-repair.test.ts','infra/scripts/prepare-research-fast-path-resilient-pilot-recovery.ts',
 `${pilotRoot}/manifest.json`,`${pilotRoot}/validator-scope-input.json`,`${resolvedRoot}/launch-plan.json`,`${base}/step5-pilot-settings-binding-diagnostic-20261103/evidence.json`,
 `${base}/${sourceMaterialization}/launch-plan.redacted.json`,
 ...(currentRecovery?['infra/lib/scientific-worker-iam-renewal.ts','infra/test/scientific-worker-iam-renewal.test.ts','infra/lib/scientific-worker-iam-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts','infra/scripts/run-research-fast-path-step5-deployment-stage.ts',
  'infra/scripts/run-research-fast-path-resilient-pilot-iam.ts','infra/scripts/run-research-fast-path-resilient-pilot-materialization.ts',
  'infra/scripts/prepare-research-fast-path-step5-continuation.ts',
  'infra/lib/research-fast-path-step5-runtime-iam-repair.ts','infra/test/research-fast-path-step5-runtime-iam-repair.test.ts',
  'infra/scripts/diagnose-resilient-pilot-generation-container.ts',
  ...((finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?['infra/lib/scientific-companion-resources-v2.ts','infra/lib/scientific-finalizer-iam-v2.ts','infra/lib/scientific-active-campaign-rebind-v2.ts',
    'infra/test/scientific-active-rebind-review-v2.test.ts','infra/test/scientific-active-campaign-rebind-v2.test.ts']:[]),
  ...(observerRaceRecovery?['infra/lib/scientific-observer-grant-v2.ts','infra/lib/scientific-finalizer-grant-v2.ts','infra/test/scientific-observer-timing-v2.test.ts','infra/test/scientific-finalizer-grant-v2.test.ts','infra/scripts/diagnose-research-fast-path-step5-observer-binding.ts',
    `${base}/step5-observer-binding-diagnostic-20261105T135439Z/diagnostic.redacted.json`]:[])]:[]),...files.map(file=>`${pilotRoot}/settings/${file}`)];
if(validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)sourcePaths.push('artifacts/research-fast-path/20261105-validator-iam-diagnostic/DIAGNOSTIC.md','artifacts/research-fast-path/20261105-validator-iam-diagnostic/stable-scientific-execution-history-policy.json');
if(validatorBindingRecovery)sourcePaths.push('infra/test/scientific-active-campaign-rebind-v2.test.ts');
if(validatorRuntimeRecovery)sourcePaths.push('infra/scripts/prepare-research-fast-path-validator-runtime-image.ts','infra/scripts/publish-research-fast-path-validator-runtime-image.ts','infra/scripts/diagnose-scientific-validator-runtime-failure.ts','python/scripts/replay_scientific_validator_v2.py',
 `${base}/step5-validator-runtime-image-20261106/manifest.json`,`${base}/step5-validator-runtime-diagnostic-20261106/diagnostic.redacted.json`);
const packages=observerRaceRecovery?{
 controller:{directory:'artifacts/step14b/upstream-controller-package-81734e398f9445d18d6edbae5a1627b9',sha256:'sha256:cd826226cb9279a75601bf13d2e3975b6276180580f87de84d3dae5a160d9cc9'},
 observer:{directory:'artifacts/step14b/upstream-observer-package-dee00303f9ee418d857390f7c2fbada4',sha256:'sha256:38052ec1dc98b7aaa7fe4f5b372502bbd764096dd9db5217ab9358ef06aa63a1'},
 dispatcher:{directory:'artifacts/step14b/upstream-dispatcher-package-c5f5774f76d8469db26466865ab68c8d',sha256:'sha256:84ba03e8afbd0244f32a2505e84773c59017816ac3bcc94ab7600302c1aad59d'}
}:undefined;
if(packages)for(const item of Object.values(packages))sourcePaths.push(`${item.directory}/manifest.json`);
const sourceInventory=Object.fromEntries(sourcePaths.map(path=>[path,sha(readFileSync(join(root,path)))])),sourceInventoryHash=save('source-inventory.json',sourceInventory);
const limits={iamDeletePolicyVersion:4,iamCreatePolicyVersionSetDefault:4,settingsPutObject:7,launchPlanPutObject:1,ecrPublications:validatorRuntimeRecovery?1:currentRecovery?0:1,zipPublications:observerRaceRecovery?3:currentRecovery?0:3,templatePutObject:6,createChangeSet:6,executeChangeSet:6,routingInsert:1,operatorMutations:4,parentWorkflowStarts:1,automaticRetries:false,maximumConcurrentWorkers:2,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000};
 const plan={schemaVersion:'research-fast-path.resilient-pilot-recovery-plan.1',approvalId,status:'AUTHORIZED_BY_RESILIENT_CONTINUATION_PROMPT',sourceCampaign:{id:sourceCampaign,disposition:'failed; never redrive, fund or start again'},targetCampaign:{id:targetCampaign,adaptiveId:targetAdaptiveCampaign,configurationHash:prepared.configurationHash},
 fix:validatorRuntimeRecovery?'publish exactly one deterministic validator image containing the exact target campaign scope; reject any image whose baked campaign, configuration, scope hash or scope bytes differ before publication or deployment':validatorBindingRecovery?'bind validator artifact-read prefixes to the exact target campaign configuration hash and prove equality with launch plan, routing profile and workflow input before every AWS write; reject baseline or mixed bindings fail-closed':validatorIamRecovery?'renew the existing validator role artifact-read resources in the validator stage together with image/scope; preserve role identity, trust, policy actions and logging; exact-readback before finalizer':observerRaceRecovery?'allow trusted concurrent campaign-ledger progress during immutable observer/finalizer grant reads while preserving exact registration/grants and fail-closed cancellation, deadline and backwards-revision checks':finalizerRoleRecovery?'renew the existing finalizer Lambda role policy together with finalizer pins: exact campaign/grant/claim DDB keys, exact campaign/versioned S3 paths and exact qualified validator InvokeFunction; preserve role identity and trust':finalizerIamRecovery?'renew the existing finalizer-companion role policy together with its workflow: exact ConditionCheckItem campaign/grant keys, exact campaign PutItem key and exact qualified finalizer InvokeFunction; preserve role identity and trust':workerIamRecovery?'renew all six existing ECS task-role campaign/configuration documents during registered-hosts; preserve role identity, trust, task definitions and execution DP semantics':'replace legacy 1.0.0 stage settings with the exact seven pilot-cloud-capsule.1 bound settings and a recomputed configuration hash',permissionDeadlineUtc:deadline,serviceWindow:{materializeJustInTime:true,maximumSeconds:57600,minimumRemainingBeforePaidMutationSeconds:36000},
 ordered:['install exact four-policy compact renewal with durable intent/ACK','fresh read-only absence/idle/budget gate','publish seven immutable settings and bind one exact launch plan','deploy only required campaign bindings using strict semantic review','insert routing once','register/fund/start one technical campaign once','monitor and verify six stage outputs','prepare Step 6 research artifacts without starting research'],limits,
 stopOnlyFor:['interactive SSO or console IAM/quota action','uncertain mutation after read-only reconciliation','material scope expansion','READY_FOR_RESEARCH_APPROVAL']};
const planHash=save('preparation-plan.json',plan);
const manifest={schemaVersion:'research-fast-path.resilient-pilot-recovery-manifest.1',approvalId,targetCampaign,sourceInventoryHash,preflightHash,diagnosticEvidenceHash,planHash,settingsHash,scopeHash,basePlanHash,policyArtifacts,workerRoleReadbackHash,companionRoleReadbackHash,finalizerRoleReadbackHash,validatorImage,packages,limits},manifestHash=save('manifest.json',manifest);
const packet={schemaVersion:'research-fast-path.resilient-pilot-recovery-packet.1',approvalId,targetCampaign,manifestHash,sourceInventoryHash,preflightHash,diagnosticEvidenceHash,planHash,policyArtifacts,
 pilot:{configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,settingsHash,basePlanHash},workerRoleReadbackHash,companionRoleReadbackHash,finalizerRoleReadbackHash,validatorImage,packages,limits,authorizedBy:'plan/RESEARCH_FAST_PATH_RESILIENT_CONTINUATION_PROMPT.md'},packetHash=save('packet.json',packet);
console.log(JSON.stringify({status:'PASS',directory:relative(root,out).replaceAll('\\','/'),approvalId,targetCampaign,configurationHash:prepared.configurationHash,sourceInventoryHash,preflightHash,diagnosticEvidenceHash,manifestHash,packetHash,awsCalls:'read-only',awsWrites:0},null,2));
