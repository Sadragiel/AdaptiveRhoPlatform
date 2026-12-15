/** Read-only AWS preflight plus local immutable proposal materialization.
 * No AWS mutation API is present in this script. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
import {buildResearchFastPathStep5CampaignPolicyRepair,buildResearchFastPathWorkloadReadPolicyRepair} from '../lib/research-fast-path-step5-runtime-iam-repair.js';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1',profile='adaptive-rho-deploy';
assert.match(account,/^\d{12}$/,'explicit account binding required');
const sourceCampaign='v2-adaptive-e2e-20261009125600',targetCampaign='v2-adaptive-e2e-20261011185603',
 sourceAdaptiveCampaign='adaptive-e2e-20261009125600',targetAdaptiveCampaign='adaptive-e2e-20261011185603',
 approvalId='RESEARCH-FAST-PATH-STEP5-RUNTIME-IAM-REPAIR-AND-E2E-20261011-V2',
 base='artifacts/research-fast-path/20261009-simplified-path',out=join(root,base,'step5-runtime-iam-repair-proposal-v2-20261011');
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const canonical=(value:unknown)=>Buffer.from(JSON.stringify(value)+'\n');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const readJson=(path:string)=>JSON.parse(readFileSync(join(root,path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const args=(input:string[])=>[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'];
const cli=(input:string[])=>{const raw=execFileSync('aws',args(input),{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,
 stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const attempt=(input:string[])=>{try{return{status:'PASS' as const,value:cli(input)}}catch(error:any){
 const text=String(error?.stderr??error?.message??error);return{status:text.includes('AccessDenied')?'ACCESS_DENIED' as const:'ERROR' as const,
  error:text.replaceAll(account,'<ACCOUNT_ID>').replace(/\s+/g,' ').trim().slice(0,1200)};}};
const template=(stack:string)=>{const body=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;return typeof body==='string'?JSON.parse(body):body;};
const getManaged=(name:string)=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,
 document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;
 return{arn,meta,document,versions:attempt(['iam','list-policy-versions','--policy-arn',arn])};};
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return sha(bytes);};

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const executionStack=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane']).Stacks[0],
 controlStack=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane']).Stacks[0];
assert.equal(executionStack.StackStatus,'UPDATE_COMPLETE');assert.equal(controlStack.StackStatus,'UPDATE_COMPLETE');
const executionTemplate=template('AdaptiveRhoPlatform-dev-ExecutionPlane'),controlTemplate=template('AdaptiveRhoPlatform-dev-ControlPlane'),
 executionTemplateHash=contentHash(Buffer.from(JSON.stringify(executionTemplate))),controlTemplateHash=contentHash(Buffer.from(JSON.stringify(controlTemplate)));
assert.equal(executionTemplateHash,'sha256:af21bf6cf390aa64d94a3ffc7f40834b9854e2eee24e94491c068f154c9dd1df');
assert.equal(controlTemplateHash,'sha256:1829a9d7c65ac5776554e6d43ef4331c90cbd569e7e43334acded07a3c10ea5f');

const managedNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
 'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const managed=Object.fromEntries(managedNames.map(name=>[name,getManaged(name)])),runtimeInventory=getManaged('AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly');
const expectedDefaults:Record<string,string>={AdaptiveRhoScientificCampaignOperatorDev:'v9',AdaptiveRhoPlatformCampaignRenewalReadOnly:'v7',
 AdaptiveRhoPlatformCampaignRenewalPublication:'v7',AdaptiveRhoPlatformAdaptiveBaselineReadOnly:'v19'};
for(const name of managedNames){assert.equal(managed[name].meta.DefaultVersionId,expectedDefaults[name],`${name} default drift`);assert.equal(managed[name].meta.AttachmentCount,1);assert.equal(managed[name].versions.status,'PASS');assert.equal(managed[name].versions.value.Versions.length,5);}
assert.equal(runtimeInventory.meta.DefaultVersionId,'v1');assert.equal(runtimeInventory.meta.AttachmentCount,1);

const launchPath=`${base}/step4-launch-plan-20261010/launch-plan.redacted.json`,profilePath=`${base}/step4-active-registered-hosts-proposal-v3-20261010/profile.redacted.json`,
 mappingPath=`${base}/step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f/settings-publications.redacted.json`,
 failurePath=`${base}/step5-technical-e2e-20261011/failure-diagnostic.json`,resultPath=`${base}/step5-technical-e2e-20261011/e2e-result.md`;
assert.equal(sha(readFileSync(failurePath.startsWith(root)?failurePath:join(root,failurePath))),'sha256:f59a23401d3e62a9518c7b9df23a1d6c56592e14e01572af2ab601cd411415f0');
const launch=readJson(launchPath),currentProfile=readJson(profilePath),mapping=readJson(mappingPath);
assert.equal(launch.campaignId,sourceCampaign);assert.equal(currentProfile.campaignId,sourceCampaign);assert.equal(mapping.length,7);
const currentSettings=mapping.map((row:any)=>({stage:row.stage,file:row.file,body:Buffer.from(row.targetBodyBase64,'base64')}));
for(const item of currentSettings){const ref=Object.values(launch.stages).flatMap((stage:any)=>stage.settings).find((row:any)=>row.sha256===contentHash(item.body));assert(ref,'current setting not linked to launch plan');}
const originalRoot='artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03',
 originalScope=readFileSync(join(root,originalRoot,'package/validator-scope.json')),
 originalPlan=readJson('artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json'),
 originalSettings=['generation','evaluation','training','selection','execution-0','execution-1','reduction'].map(file=>({
  stage:file.startsWith('execution-')?'execution':file,file:file+'.json',body:readFileSync(join(root,originalRoot,'settings',file+'.json'))}));
const current=prepareNamedScientificCampaignRenewalV2(originalScope,'sha256:5b8ce19c247baef5b6b6b5dcdcc1b1a9043974178002af96a65a6d76ad689225',originalPlan,originalSettings as any,sourceCampaign);
assert.equal(current.scopeHash,currentProfile.scopeHash);
const next=prepareNamedScientificCampaignRenewalV2(current.scopeBytes,current.scopeHash,launch,currentSettings,targetCampaign);
const campaignRepair=buildResearchFastPathStep5CampaignPolicyRepair({accountId:account,sourceCampaign,targetCampaign,sourceAdaptiveCampaign,targetAdaptiveCampaign,
 configurationHash:launch.configurationHash,policies:Object.fromEntries(managedNames.map(name=>[name,managed[name].document])),sourcePlan:launch,targetSettings:next.settings});
const workloadRepair=buildResearchFastPathWorkloadReadPolicyRepair({accountId:account,before:runtimeInventory.document});

const functionArns=[currentProfile.validator.functionArn,currentProfile.completion.finalizerArn,
 `arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:6`,
 `arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-observer:5`,
 `arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:7`];
const functions=functionArns.map(arn=>{const value=cli(['lambda','get-function','--function-name',arn]).Configuration;assert.equal(value.FunctionArn,arn);assert.equal(value.State,'Active');
 return{FunctionArn:value.FunctionArn,Version:value.Version,CodeSha256:value.CodeSha256,State:value.State,Role:value.Role,Timeout:value.Timeout,MemorySize:value.MemorySize,Environment:value.Environment,Architectures:value.Architectures,PackageType:value.PackageType};});
const workflowArns=[currentProfile.completion.companionVersionArn,
 `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-observer:5`,
 `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-launch:6`,
 `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-v2`];
const workflows=workflowArns.map(arn=>{const value=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(value.status,'ACTIVE');return{stateMachineArn:value.stateMachineArn,status:value.status,roleArn:value.roleArn,type:value.type,definitionHash:contentHash(Buffer.from(value.definition))};});
const workload={ecsRunning:attempt(['ecs','list-tasks','--cluster','adaptive-rho-dev','--desired-status','RUNNING']),
 ecsPending:attempt(['ecs','list-tasks','--cluster','adaptive-rho-dev','--desired-status','PENDING']),
 workflows:Object.fromEntries(['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'].map(name=>[name,
  attempt(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','10'])]))};
const workloadRows=[workload.ecsRunning,workload.ecsPending,...Object.values(workload.workflows)];
for(const row of workloadRows){assert(['PASS','ACCESS_DENIED'].includes(row.status),'unexpected workload preflight error');
 if(row.status==='PASS')assert.equal((row.value.taskArns??row.value.executions??[]).length,0,'active workload present');}
const campaignReads={source:attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${sourceCampaign}`},sk:{S:'STATE'}}),'--consistent-read']),
 target:attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${targetCampaign}`},sk:{S:'STATE'}}),'--consistent-read']),
 ledger:attempt(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'MONTH#2026-10'},sk:{S:'EXECUTION_RESERVATIONS'}}),'--consistent-read'])};
for(const row of Object.values(campaignReads))assert(['PASS','ACCESS_DENIED'].includes(row.status),`unexpected campaign preflight error: ${JSON.stringify(row)}`);
if(campaignReads.source.status==='PASS')assert(campaignReads.source.value.Item,'source campaign closure row missing');
if(campaignReads.target.status==='PASS')assert.equal(campaignReads.target.value.Item,undefined,'target campaign already exists');
if(campaignReads.ledger.status==='PASS')assert.equal(Number(campaignReads.ledger.value.Item?.reserved_micro_usd?.N),1664880,'October ledger drift');
const budgets=['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd'].map(name=>cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget);
assert(budgets.every(row=>Number(row.CalculatedSpend.ActualSpend.Amount)<Number(row.BudgetLimit.Amount)),'AWS Budget exceeded');

mkdirSync(out,{recursive:false});
const policyArtifacts:Record<string,unknown>={};
for(const [name,pair] of Object.entries({...campaignRepair.policies,AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly:workloadRepair})){
 const beforeHash=save(`${name}.before.redacted.json`,pair.before),afterHash=save(`${name}.after.redacted.json`,pair.after);
 policyArtifacts[name]={before:`${name}.before.redacted.json`,beforeSha256:beforeHash,after:`${name}.after.redacted.json`,afterSha256:afterHash,
  beforeNonWhitespaceChars:JSON.stringify(pair.before).replace(/\s/g,'').length,afterNonWhitespaceChars:JSON.stringify(pair.after).replace(/\s/g,'').length};
}
const settingsRows=next.settings.map(row=>({stage:row.stage,file:row.file,source:launch.stages[row.stage].settings.find((ref:any)=>currentSettings.find((item:any)=>item.stage===row.stage&&item.file===row.file&&contentHash(item.body)===ref.sha256)),
 target:{key:row.key,sha256:row.sha256,bytes:row.bytes,bodyBase64:Buffer.from(row.body).toString('base64')}}));
const settingsHash=save('settings-publications.redacted.json',settingsRows);
const preflight={schemaVersion:'research-fast-path.step5-runtime-iam-repair-preflight.1',capturedAt:new Date().toISOString(),profile,region,
 identity:{role:'AdaptiveRhoPlatformDeploymentRole'},stacks:{ExecutionPlane:{status:executionStack.StackStatus,templateSha256:executionTemplateHash},ControlPlane:{status:controlStack.StackStatus,templateSha256:controlTemplateHash}},
 functions,workflows,budgets,managedPolicies:Object.fromEntries([...managedNames,'AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly'].map(name=>{const row=name==='AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly'?runtimeInventory:managed[name];return[name,{defaultVersionId:row.meta.DefaultVersionId,attachmentCount:row.meta.AttachmentCount,versionInventory:row.versions}]})),
 workload,campaignReads,result:'PASS_WITH_EXPECTED_READ_PERMISSION_GATES',requiredBeforeAnyNonIamWrite:['install exact workload read policy repair','install target operator read/mutation scope','freshly prove ECS and Step Functions idle','freshly prove target campaign/admission/grants/routing absent','freshly read October ledger']};
const preflightHash=save('preflight.redacted.json',preflight);
const sourcePaths=['infra/lib/research-fast-path-step5-runtime-iam-repair.ts','infra/test/research-fast-path-step5-runtime-iam-repair.test.ts','infra/lib/research-fast-path-runtime-iam.ts','infra/lib/scientific-upstream-policies-v2.ts','infra/lib/scientific-campaign-renewal-v2.ts','infra/scripts/prepare-research-fast-path-step5-runtime-iam-repair-proposal.ts',launchPath,profilePath,mappingPath,failurePath,resultPath];
const sourceInventory=Object.fromEntries(sourcePaths.map(path=>[path,sha(readFileSync(join(root,path)))])),sourceInventoryHash=save('source-inventory.json',sourceInventory);
const preparation={schemaVersion:'research-fast-path.step5-runtime-iam-repair-plan.1',status:'READY_FOR_SINGLE_COMBINED_APPROVAL',approvalId,region,
 sourceCampaign:{id:sourceCampaign,disposition:'cancelled; never resume, redrive, overwrite or refund'},targetCampaign:{id:targetCampaign,adaptiveId:targetAdaptiveCampaign,configurationHash:launch.configurationHash},supersedesLocalDraft:`${base}/step5-runtime-iam-repair-proposal-20261011`,
 evidence:{preflightSha256:preflightHash,failureDiagnosticSha256:'sha256:f59a23401d3e62a9518c7b9df23a1d6c56592e14e01572af2ab601cd411415f0',sourceInventorySha256:sourceInventoryHash},
 orderedExecution:[
  {id:'iam-read-and-campaign-scope',writes:{iamDeletePolicyVersion:5,iamCreatePolicyVersionSetDefault:5},rule:'For each of five named existing managed policies, require exact default/before bytes. If and only if it has five versions, delete its oldest non-default version; create the exact reviewed after document as default. Create no policy and attach nothing.'},
  {id:'post-iam-safety-gate',writes:{total:0},rule:'Freshly prove target campaign/admission/grants/routing absent, October ledger headroom, ECS RUNNING/PENDING empty, relevant Step Functions RUNNING empty, both stacks stable, budgets under limit. Stop on any mismatch.'},
  {id:'immutable-settings-and-plan',writes:{conditionalVersionedS3PutObject:8},rule:'Copy seven exact campaign-only settings bodies with If-None-Match:* and full VersionId/hash/byte readback; derive and publish exactly one launch plan only from those seven receipts. No capsule, ECR or ZIP publication.'},
  {id:'six-stage-deployment-repair',stages:['active-validator','active-finalizer','active-companion','active-registered-hosts-plus-six-exact-runtime-IAM-documents','active-remaining-workflows','active-parent'],writes:{conditionalVersionedTemplatePutObject:6,cloudformationCreateChangeSet:6,cloudformationExecuteChangeSet:6},rule:'At each stage project only target-campaign plan/profile/qualified references and the exact scientificUpstreamPoliciesV2 documents; review semantic change set, execute once, wait for UPDATE_COMPLETE and exact qualified readback before the next stage.'},
  {id:'routing-and-one-technical-e2e',writes:{conditionalRoutingInsert:1,operatorMutations:4,parentWorkflowStarts:1},rule:'After complete deployment readback, insert one target routing row, register once, fund validator/observer once, fund launch once, start one parent workflow, monitor and verify six stage outputs. No retry or redrive.'},
 ],
 caps:{iamWrites:10,s3PutObject:14,cloudFormationWrites:12,routingWrites:1,operatorMutationCalls:4,parentWorkflowStarts:1,ecrPublications:0,capsulePublications:0,controllerZipPublications:0,automaticRetries:false,maximumConcurrentWorkers:2,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000},
 mandatoryRuntimeIamGate:{documents:['ScientificV2DispatcherRole/ScopedScientificObservation','ScientificV2ObserverRole/ScopedScientificObservation','ScientificV2ObserverWorkflowRole/InvokePinnedObserver','ScientificV2LaunchWorkflowRole/BoundedScientificLaunch','ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'],comparison:'complete semantic equality with scientificUpstreamPoliciesV2(target profile, target routing binding, target launch plan)'},
 resultRequired:['parent execution SUCCEEDED','six versioned stage manifests and objects verified','configuration/dependency ancestry verified','no running task/execution remains','campaign reservation unchanged except exact approved reservation'],
 stopOn:['AccessDenied after approved IAM repair','policy/default drift','target identity already exists','active or uncertain workload','budget/ledger mismatch','unreviewed CloudFormation effect','rollback','immutable key collision','uncertain AWS mutation outcome','failed result integrity'],executionAuthorized:false,awsWrites:0};
const preparationHash=save('preparation-plan.json',preparation);
const manifest={schemaVersion:'research-fast-path.step5-runtime-iam-repair-manifest.1',approvalId,campaignId:targetCampaign,sourceInventoryHash,preflightHash,preparationHash,
 policyArtifacts,settingsHash,limits:preparation.caps,executionAuthorized:false,awsWrites:0},manifestHash=save('manifest.json',manifest);
const packet={schemaVersion:'research-fast-path.step5-runtime-iam-repair-packet.1',approvalId,campaignId:targetCampaign,manifestHash,sourceInventoryHash,preflightHash,preparationHash,
 policyArtifacts,settings:{path:'settings-publications.redacted.json',sha256:settingsHash,count:7,newScopeHash:next.scopeHash},
 deferredMaterialization:{launchPlanRequiresSevenNewVersionIds:true,qualifiedVersionsRequireObservedCloudFormationReadback:true,routingRequiresCompletedDeploymentReadback:true,serviceWindowMaterializedJustInTime:true},
 limits:preparation.caps,executionAuthorized:false,awsWrites:0},packetHash=save('packet.json',packet);
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, packet \`${packetHash}\` і source inventory \`${sourceInventoryHash}\`.\n\nДозволяю в одному послідовному durable запуску підготувати й виконати exact repair для нової technical campaign \`${targetCampaign}\`, а після повного PASS — запустити рівно один technical E2E цієї campaign.\n\nIAM: дозволяю змінити лише п’ять наявних managed policies з packet exact before/after documents. Для кожної policy: якщо versions=5, видалити лише oldest non-default version; потім створити одну нову version одразу default. Максимум 10 IAM writes. Нові policies не створювати й нічого не attach/detach.\n\nПісля IAM repair обов’язковий свіжий read-only safety gate: два стеки stable, ECS RUNNING/PENDING=0, relevant Step Functions RUNNING=0, target campaign/admission/grants/routing absent, October ledger і два AWS Budgets мають достатній запас.\n\nPreparation: максимум 8 conditional versioned S3 PutObject для семи settings та одного launch plan; максимум шість staged deployments, кожен не більше одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після semantic review — разом максимум 14 S3 PutObject і 12 CloudFormation writes. У stage active-registered-hosts обов’язково встановити й exact-verify всі шість campaign-bound runtime IAM documents. ECR, capsule і controller ZIP publications — 0.\n\nПісля exact deployment readback дозволяю один conditional routing insert, максимум чотири operator mutations: одна registration, funding validator/observer, funding launch і запуск рівно одного parent workflow. Combined reservation максимум 999440 microUSD, adaptive child максимум 167000 microUSD, максимум два simultaneous workers. Дозволяю monitoring, six-stage result verification та campaign-scoped emergency stop.\n\nСкасовану campaign \`${sourceCampaign}\` не відновлювати, не redrive-ити, не перефінансовувати й не перезапускати. Без додаткових кампаній, ручних Lambda invocations, automatic retries, deletions поза exact non-default IAM versions, або повторного workflow start. При AccessDenied після repair, drift, existing target identity, active/uncertain workload, budget mismatch, unreviewed effect, rollback, immutable collision або uncertain AWS call — зупинитися. Цей technical E2E не є dissertation evidence.`;
writeFileSync(join(out,'COMBINED-APPROVAL.md'),prompt+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,campaignId:targetCampaign,
 sourceInventoryHash,preflightHash,preparationHash,manifestHash,packetHash,policyArtifacts,settingsHash,awsCalls:'read-only',awsWrites:0},null,2));
