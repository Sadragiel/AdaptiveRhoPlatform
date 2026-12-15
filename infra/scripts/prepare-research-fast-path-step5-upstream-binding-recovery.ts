/** Read-only AWS preflight and local immutable proposal for the proven
 * upstream-registry cold-start timeout repair. This script has no AWS writes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
import {buildResearchFastPathStep5CampaignPolicyRepair} from '../lib/research-fast-path-step5-runtime-iam-repair.js';
import {scientificUpstreamRegistryReadTimingV2} from '../lib/scientific-upstream-host-v2.js';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1',profile='adaptive-rho-deploy';
assert.match(account,/^\d{12}$/,'explicit account binding required');
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const sourceCampaign=recoveryV6?'v2-adaptive-e2e-20261011221453':'v2-adaptive-e2e-20261011185603',targetCampaign=recoveryV6?'v2-adaptive-e2e-20261012002000':'v2-adaptive-e2e-20261011221453',
 sourceAdaptiveCampaign=recoveryV6?'adaptive-e2e-20261011221453':'adaptive-e2e-20261011185603',targetAdaptiveCampaign=recoveryV6?'adaptive-e2e-20261012002000':'adaptive-e2e-20261011221453',
 approvalId=recoveryV6?'RESEARCH-FAST-PATH-STEP5-LOG-OPTIONS-REPAIR-AND-E2E-20261012':'RESEARCH-FAST-PATH-STEP5-UPSTREAM-BINDING-REPAIR-AND-E2E-20261011',
 base='artifacts/research-fast-path/20261009-simplified-path',out=join(root,base,recoveryV6?'step5-log-options-recovery-proposal-v6-attempt2-20261012':'step5-upstream-binding-recovery-proposal-v5-20261011');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const readJson=(path:string)=>JSON.parse(readFileSync(join(root,path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const args=(input:string[])=>[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'];
const cli=(input:string[])=>{const raw=execFileSync('aws',args(input),{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,
 stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const attempt=(input:string[])=>{try{return{status:'PASS' as const,value:cli(input)}}catch(error:any){const message=String(error?.stderr??error?.message??error)
 .replaceAll(account,'<ACCOUNT_ID>').replace(/\s+/g,' ').trim().slice(0,1200);return{status:message.includes('AccessDenied')?'ACCESS_DENIED' as const:'ERROR' as const,error:message};}};
const template=(stack:string)=>{const body=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;return typeof body==='string'?JSON.parse(body):body;};
const managed=(name:string)=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,
 document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document,
 versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;return{arn,meta,document,versions};};
mkdirSync(out,{recursive:false});
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return sha(bytes);};

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const executionStack=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane']).Stacks[0],
 controlStack=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane']).Stacks[0];
assert.equal(executionStack.StackStatus,'UPDATE_COMPLETE');assert.equal(controlStack.StackStatus,'UPDATE_COMPLETE');
const executionTemplate=template('AdaptiveRhoPlatform-dev-ExecutionPlane'),controlTemplate=template('AdaptiveRhoPlatform-dev-ControlPlane');
const stackEvidence={ExecutionPlane:{status:executionStack.StackStatus,templateSha256:contentHash(Buffer.from(JSON.stringify(executionTemplate)))},
 ControlPlane:{status:controlStack.StackStatus,templateSha256:contentHash(Buffer.from(JSON.stringify(controlTemplate)))}};
const ecs={running:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,
 pending:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns};
assert.deepEqual(ecs.running,[]);assert.deepEqual(ecs.pending,[]);
const workflowNames=['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'];
const runningWorkflows=Object.fromEntries(workflowNames.map(name=>[name,attempt(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','20'])]));
for(const row of Object.values(runningWorkflows))assert.notEqual(row.status,'ERROR','workflow read failed');
const targetRows=Object.fromEntries(['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#'].map(pk=>[pk,
 attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk+targetCampaign},sk:{S:pk.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE'}}),'--consistent-read'])]));
for(const row of Object.values(targetRows)){assert.notEqual(row.status,'ERROR');if(row.status==='PASS')assert.equal(row.value.Item,undefined,'target identity already exists');}
const budgets=['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd'].map(name=>cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget);
assert(budgets.every(row=>Number(row.CalculatedSpend.ActualSpend.Amount)<Number(row.BudgetLimit.Amount)),'AWS Budget exceeded');

const managedNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const policies=Object.fromEntries(managedNames.map(name=>[name,managed(name)]));
for(const row of Object.values(policies)){assert.equal(row.meta.AttachmentCount,1);assert(row.versions.length>=1&&row.versions.length<=5);}
const originalRoot='artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03',
 originalScope=readFileSync(join(root,originalRoot,'package/validator-scope.json')),
 originalPlan=readJson('artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json'),
 originalSettings=['generation','evaluation','training','selection','execution-0','execution-1','reduction'].map(file=>({stage:file.startsWith('execution-')?'execution':file,file:file+'.json',body:readFileSync(join(root,originalRoot,'settings',file+'.json'))})),
 priorLaunch=readJson(`${base}/step4-launch-plan-20261010/launch-plan.redacted.json`),
 priorRows=readJson(`${base}/step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f/settings-publications.redacted.json`),
 priorSettings=priorRows.map((row:any)=>({stage:row.stage,file:row.file,body:Buffer.from(row.targetBodyBase64,'base64')})),
 firstSourceLaunch=readJson(`${base}/step5-campaign-materialization-20261011/launch-plan.redacted.json`),
 firstSourceRows=readJson(`${base}/step5-runtime-iam-repair-proposal-v2-20261011/settings-publications.redacted.json`),
 firstSourceSettings=firstSourceRows.map((row:any)=>({stage:row.stage,file:row.file,body:Buffer.from(row.target.bodyBase64,'base64')})),
 sourceLaunch=recoveryV6?readJson(`${base}/step5-upstream-binding-materialization-20261011/launch-plan.redacted.json`):firstSourceLaunch,
 sourceRows=recoveryV6?readJson(`${base}/step5-upstream-binding-recovery-proposal-v5-20261011/settings-publications.redacted.json`):firstSourceRows,
 sourceSettings=sourceRows.map((row:any)=>({stage:row.stage,file:row.file,body:Buffer.from(row.target.bodyBase64,'base64')}));
assert.equal(sourceLaunch.campaignId,sourceCampaign);
const prior=prepareNamedScientificCampaignRenewalV2(originalScope,contentHash(originalScope),originalPlan,originalSettings as any,'v2-adaptive-e2e-20261009125600'),
 current=prepareNamedScientificCampaignRenewalV2(prior.scopeBytes,prior.scopeHash,priorLaunch,priorSettings,'v2-adaptive-e2e-20261011185603'),
 sourcePrepared=recoveryV6?prepareNamedScientificCampaignRenewalV2(current.scopeBytes,current.scopeHash,firstSourceLaunch,firstSourceSettings,sourceCampaign):current,
 next=prepareNamedScientificCampaignRenewalV2(sourcePrepared.scopeBytes,sourcePrepared.scopeHash,sourceLaunch,sourceSettings,targetCampaign);
const repair=buildResearchFastPathStep5CampaignPolicyRepair({accountId:account,sourceCampaign,targetCampaign,sourceAdaptiveCampaign,targetAdaptiveCampaign,
 configurationHash:sourceLaunch.configurationHash,policies:Object.fromEntries(managedNames.map(name=>[name,policies[name].document])),sourcePlan:sourceLaunch,targetSettings:next.settings});
const policyArtifacts:Record<string,unknown>={};
for(const [name,pair] of Object.entries(repair.policies)){policyArtifacts[name]={beforeSha256:save(`${name}.before.redacted.json`,pair.before),afterSha256:save(`${name}.after.redacted.json`,pair.after),
 beforeDefaultVersion:policies[name].meta.DefaultVersionId,versionCount:policies[name].versions.length};}
const settings=next.settings.map(row=>({stage:row.stage,file:row.file,target:{key:row.key,sha256:row.sha256,bytes:row.bytes,bodyBase64:Buffer.from(row.body).toString('base64')}}));
const settingsHash=save('settings-publications.redacted.json',settings);
const packages=recoveryV6?{controller:{directory:'artifacts/step14b/upstream-controller-package-dbf45a74abcd477688041a8b90c84111',sha256:'sha256:8fbabcc9c6f869f46ce96b71a910068322c8b9d1653b9b24bdf015ce6a3ee06f'},
 observer:{directory:'artifacts/step14b/upstream-observer-package-2f79fde62e2c4e44b0104951ba7037d2',sha256:'sha256:2977116fe6aa97a4bc97bac76b45a78fac85cbcef0a91a96a270b20b4e9c321b'},
 dispatcher:{directory:'artifacts/step14b/upstream-dispatcher-package-e34768be0f76419ba5e141f5b248699a',sha256:'sha256:b9efbd9eabdf68f7eca79411ed68b979010599dd27e6837686d20f1ae41b3d07'}}:{controller:{directory:'artifacts/step14b/upstream-controller-package-707d4cd9639941adbb1c21210e682ccb',sha256:'sha256:4142e83d5da50d7d95ac610af74e3afe721a4202d8fb441b60025369d1ce2478'},
 observer:{directory:'artifacts/step14b/upstream-observer-package-e82687cfb4eb4befa90e860f62be30a0',sha256:'sha256:0343555d581d8744995f0eecfe87f622bca7e80cb0f8d288332a43ea1d18acec'},
 dispatcher:{directory:'artifacts/step14b/upstream-dispatcher-package-e47a9fc71f3d47a9bf044beaaf508aee',sha256:'sha256:abfcd15117d809a0a8a7bb7136fc916d1dbb717fc9aaa34ab91201b621db29f7'}};
for(const [kind,item] of Object.entries(packages)){const manifest=readJson(`${item.directory}/manifest.json`);assert.equal(manifest.kind,kind);assert.equal('sha256:'+manifest.builds[0].sha256,item.sha256);assert.equal(manifest.builds[0].sha256,manifest.builds[1].sha256);}
const activeCount=Object.values(runningWorkflows).flatMap((row:any)=>row.status==='PASS'?row.value.executions:[]).length;
const preflight={schemaVersion:'research-fast-path.step5-upstream-binding-recovery-preflight.1',capturedAt:new Date().toISOString(),profile,region,identity:{role:'AdaptiveRhoPlatformDeploymentRole'},
 stacks:stackEvidence,ecs,runningWorkflows,targetRows,budgets,managedPolicies:Object.fromEntries(managedNames.map(name=>[name,{defaultVersionId:policies[name].meta.DefaultVersionId,versionCount:policies[name].versions.length}])),
 result:activeCount===0?'PASS':'PASS_LOCAL_PROPOSAL_SOURCE_CAMPAIGN_DRAIN_REQUIRED',requiredBeforeFirstWrite:'all relevant Step Functions RUNNING=0'};
const preflightHash=save('preflight.redacted.json',preflight);
const repairEvidence={schemaVersion:'research-fast-path.step5-upstream-binding-repair-evidence.1',result:'PASS',cause:recoveryV6?{summary:'order-sensitive JSON serialization rejected an exact CloudWatch log option map',
 observedInvocation:{requestResult:'PASS after repair',durableBoundary:'before LAUNCH_INTENT and ecs:RunTask'},oldComparison:'JSON.stringify(actual) === JSON.stringify(expected)',newComparison:'exact sorted key set and exact values',
 excluded:['task-definition identity mismatch','image or role mismatch','runtime platform mismatch','network timeout','deadline']}: {summary:'DynamoDB registry connection timeout was too short for a Lambda cold start',
 observedInvocation:{start:'2026-10-11T18:57:56.547Z',error:'2026-10-11T18:57:57.076Z',elapsedMs:529},oldTiming:{connectionTimeoutMs:500,requestTimeoutMs:1500,abortAfterMs:2000},newTiming:scientificUpstreamRegistryReadTimingV2,
 excluded:['routing row/profile mismatch','controller event mismatch','runtime IAM denial','active ECS task']},invariants:{sdkMaxAttempts:1,automaticRetry:false,validation:'exact key/value equality',campaignRedrive:false},
 diagnostics:recoveryV6?['sha256:0be58b7a854113bd3cb60171a287c897c3379774596bde3f78f99f815d94d782','sha256:e7513c7e06953b59b00c4f6d891aa9fcb06c5d173a2416055c5e61caf036e2f8']:['sha256:17e68e9a829fafbb9e8ec41e7ec2823eb02194f623a5f8e0c1bbaf2c32c39ec5','sha256:fa66236cc0c9f34bf3d0748a1b0a01a7e555345cfbaff81ec3a8a047a4ebf878'],verification:recoveryV6?{build:'PASS',focusedTests:'10/10 PASS',fullTests:'2298/2298 PASS',cdkSynth:'PASS'}:{build:'PASS',focusedTests:'44/44 PASS',fullTests:'2295/2295 PASS',cdkSynth:'PASS'}};
const repairEvidenceHash=save('repair-evidence.json',repairEvidence);
const sourcePaths=recoveryV6?['infra/lib/scientific-launch-request-v2.ts','infra/test/scientific-launch-request-v2.test.ts','infra/lib/research-fast-path-step5-runtime-iam-repair.ts','infra/lib/scientific-campaign-renewal-v2.ts','infra/scripts/package-scientific-upstream.ps1','infra/scripts/prepare-research-fast-path-step5-upstream-binding-recovery.ts','infra/scripts/diagnose-research-fast-path-step5-controller-boundary.ts',
 `${base}/step5-controller-boundary-diagnostic-20261011T211018Z/evidence.json`,`${base}/step5-log-options-orphan-capacity-transaction-recovery-20261012/completion.json`,`${base}/step5-upstream-binding-materialization-20261011/launch-plan.redacted.json`]:['infra/lib/scientific-upstream-host-v2.ts','infra/test/scientific-upstream-registry-v2.test.ts','infra/lib/research-fast-path-step5-runtime-iam-repair.ts','infra/test/research-fast-path-step5-runtime-iam-repair.test.ts','infra/lib/scientific-campaign-renewal-v2.ts','infra/scripts/package-scientific-upstream.ps1','infra/scripts/prepare-research-fast-path-step5-upstream-binding-recovery.ts',
 `${base}/step5-upstream-binding-diagnostic-20261011T190805Z/diagnostic.redacted.json`,`${base}/step5-controller-event-replay-20261011T191020Z/replay.redacted.json`,`${base}/step5-campaign-materialization-20261011/launch-plan.redacted.json`];
const sourceInventory=Object.fromEntries(sourcePaths.map(path=>[path,sha(readFileSync(join(root,path)))]));for(const item of Object.values(packages))sourceInventory[`${item.directory}/manifest.json`]=sha(readFileSync(join(root,item.directory,'manifest.json')));
const sourceInventoryHash=save('source-inventory.json',sourceInventory);
const limits={iamPolicyVersionDeletes:4,iamPolicyVersionCreates:4,settingsAndPlanPutObject:8,upstreamZipPutObject:3,templatePutObject:6,cloudFormationCreateChangeSet:6,cloudFormationExecuteChangeSet:6,routingInsert:1,operatorMutations:4,parentWorkflowStarts:1,automaticRetries:false,maximumConcurrentWorkers:2,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000};
const preparation={schemaVersion:'research-fast-path.step5-upstream-binding-recovery-plan.1',status:'READY_FOR_COMBINED_APPROVAL',approvalId,sourceCampaign:{id:sourceCampaign,disposition:'failed; never redrive, refund, or restart'},targetCampaign:{id:targetCampaign,adaptiveId:targetAdaptiveCampaign,configurationHash:sourceLaunch.configurationHash},
 evidence:{preflightHash,repairEvidenceHash,sourceInventoryHash},repair:{onlyChange:recoveryV6?'semantic exact equality for log-option object keys/values independent of insertion order':'registry read transport timing 500/1500/2000 -> 3000/8000/10000 ms',validationUnchanged:!recoveryV6,maxAttempts:1,packages},
 orderedExecution:['renew four exact campaign-scoped managed policies','fresh no-active-workload/budget/identity gate','publish seven immutable settings and one launch plan','publish three immutable upstream ZIPs','six strictly reviewed staged deployments including exact runtime IAM','insert one routing row','register and fund once','start one parent workflow','verify all six stages'],
 limits,stopOn:['AccessDenied','policy or stack drift','source campaign still RUNNING','target identity exists','active or uncertain workload','budget mismatch','unreviewed effect','rollback','immutable collision','uncertain AWS call'],executionAuthorized:false,awsWrites:0};
const preparationHash=save('preparation-plan.json',preparation);
const manifest={schemaVersion:'research-fast-path.step5-upstream-binding-recovery-manifest.1',approvalId,campaignId:targetCampaign,sourceInventoryHash,preflightHash,repairEvidenceHash,preparationHash,policyArtifacts,settingsHash,packages,limits,executionAuthorized:false,awsWrites:0};
const manifestHash=save('manifest.json',manifest);
const packet={schemaVersion:'research-fast-path.step5-upstream-binding-recovery-packet.1',approvalId,campaignId:targetCampaign,manifestHash,sourceInventoryHash,preflightHash,repairEvidenceHash,preparationHash,policyArtifacts,settings:{path:'settings-publications.redacted.json',sha256:settingsHash,count:7,newScopeHash:next.scopeHash},packages,limits,
 deferred:{settingsVersionIds:true,launchPlanVersionId:true,upstreamZipVersionIds:true,qualifiedLambdaAndWorkflowVersions:true,routingDigest:true,serviceWindowMaterializedJustInTime:true},executionAuthorized:false,awsWrites:0};
const packetHash=save('packet.json',packet);
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, packet \`${packetHash}\` і source inventory \`${sourceInventoryHash}\`.\n\nДозволяю одним послідовним durable запуском виконати exact upstream-binding timeout repair і один новий technical E2E для campaign \`${targetCampaign}\`. Поточну failed campaign \`${sourceCampaign}\` не redrive-ити, не перефінансовувати, не перереєстровувати й не запускати повторно.\n\nДо першого write обов'язковий fresh read-only gate: обидва стеки UPDATE_COMPLETE, ECS RUNNING/PENDING=0, усі relevant Step Functions RUNNING=0, target campaign/admission/grants/routing absent, бюджети й October ledger мають достатній запас. Якщо source parent execution ще RUNNING — лише read-only monitor і зупинитися без writes.\n\nIAM: змінити лише чотири наявні campaign-scoped managed policies за exact before/after documents packet. Для кожної: якщо versions=5, видалити лише oldest non-default; створити одну exact new version одразу default. Максимум 8 IAM writes; нічого не attach/detach і не створювати нових policies.\n\nMaterialization/deployment: максимум 8 conditional versioned PutObject для семи settings і одного launch plan; рівно три conditional immutable ZIP publications з packet hashes для controller/observer/dispatcher; максимум шість template PutObject, шість CreateChangeSet і шість ExecuteChangeSet після strict two-view review. У registered-hosts встановити exact new ZIP receipts і шість exact target-campaign runtime IAM documents; потім exact qualified readback перед наступним stage.\n\nПісля PASS дозволяю один conditional routing insert, максимум чотири operator mutations (registration, validator/observer funding, launch funding, one parent StartExecution), рівно один parent workflow start, monitoring і six-stage result verification. Combined reservation максимум 999440 microUSD, adaptive child максимум 167000 microUSD, максимум два simultaneous workers.\n\nБез інших IAM/ECR/CloudFormation/S3 writes, додаткових кампаній, ручних Lambda invocations, automatic retries, redrive або повторного workflow start. При AccessDenied, drift, active/uncertain workload, budget mismatch, unreviewed effect, rollback, immutable collision або uncertain AWS call — зупинитися. Цей technical E2E не є dissertation evidence.`;
writeFileSync(join(out,'COMBINED-APPROVAL.md'),prompt+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,campaignId:targetCampaign,repairEvidenceHash,sourceInventoryHash,preflightHash,preparationHash,manifestHash,packetHash,activeWorkflowCount:activeCount,awsCalls:'read-only',awsWrites:0},null,2));
