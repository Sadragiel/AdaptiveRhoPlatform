/** Immutable proposal after the production adaptive admission failure.
 * Consumes only completed local/read-only evidence and performs no AWS call. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261118160000',targetCampaign='v2-adaptive-e2e-20261118190000';
const approvalId='RESEARCH-FAST-PATH-ADAPTIVE-ADMISSION-PHASE-DIAGNOSTIC-AND-E2E-20261118';
const out=join(root,'artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const bytes=(path:string)=>readFileSync(join(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261118T151842Z/status-08139649-c4ad-4077-a53f-e3d54652dcc2.json';
const priorDiagnosticPath='artifacts/research-fast-path/adaptive-admission-transaction-failure-20261118/terminal-diagnostic-evidence.json';
const capturePath='artifacts/step14b/pilot-lineage-runtime-c53ad9beff710957/diagnostic.redacted.json';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-c53ad9beff710957/fixture.json';
const localTransactionPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-local-transaction.json';
const iamPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-iam-diagnostic.json';
const preflightPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-preflight-blocker.json';
const verificationPath='artifacts/step14b/adaptive-host-package-2091511f72004e1e86cf0935e8dc8f90/verification-1795018866509/verification.json';
const validatorPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-materialization/binding-qualification.json';
const packetPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-qualified-packet.json';
const image='adaptive-rho-adaptive-host:local-2091511f',imageDigest='sha256:31d1fa1926946ce0682e8c1a03ec29e0472e3940a637cfc44386663e345c3bca';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');
const capture=json(capturePath);assert.equal(capture.campaign,failedCampaign);assert.equal(capture.generationContexts,40);assert.equal(capture.selectionContexts,8);
const local=json(localTransactionPath);assert.equal(local.status,'PASS_EXACT_ADMISSION_TRANSACTION_DYNAMODB_LOCAL');assert.equal(local.awsWrites,0);assert.equal(local.adaptiveAdmissionCreated,true);
const iam=json(iamPath);assert.equal(iam.status,'PASS');assert.equal(iam.allowedCases,6);assert.equal(iam.negativeCases,2);assert.equal(iam.awsWrites,0);assert.equal(iam.permissionsBoundary,null);assert.deepEqual(iam.attachedManagedPolicies,[]);
const preflight=json(preflightPath);assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');assert.equal(preflight.targetIdentity,'ABSENT');assert.equal(preflight.awsWrites,0);
assert.deepEqual(preflight.ledger,{reservedMicroUsd:15784800,capMicroUsd:16000000,headroomMicroUsd:215200,exactCampaignReservationMicroUsd:789240,
 adaptiveChildMaximumMicroUsd:167000,deficitMicroUsd:574040,minimumRequiredCapMicroUsd:16574040,proposedCapMicroUsd:17000000});
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);
assert.equal(verification.failureRedaction.launchStageVisible,true);assert.equal(verification.failureRedaction.unknownAndMixedStderrSuppressed,true);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',image],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,imageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');
const materialization=json(materializationPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(packet.context.campaignId,targetCampaign);
assert.equal(packet.adaptive?.platformImageDigest,imageDigest);assert.equal(packet.context.runtime.validatorImage.digest,validator.imageDigest);

const diagnostic={schemaVersion:'research-fast-path.adaptive-admission-phase-diagnostic.1',failedCampaign,targetCampaign,
 terminalEvidenceSha256:sha(bytes(terminalPath)),priorDiagnosticEvidenceSha256:sha(bytes(priorDiagnosticPath)),exactPilotCaptureSha256:sha(bytes(capturePath)),fixtureSha256:sha(bytes(fixturePath)),
 findings:{failureBoundary:'after exact 40/8 source preparation and before confirmed adaptive admission/controller start',rawProductionExceptionMasked:true,
  exactPrewriteReplay:'PASS_REACHED_FIRST_ADMISSION_TRANSACTION',exactDynamoDbLocalTransaction:local.status,
  liveInlinePolicySimulation:{allowed:iam.allowedCases,negativeDeny:iam.negativeCases,permissionsBoundary:false,attachedManagedPolicies:0},
  iamExpansionRequired:false,provenRootCause:false,remainingProductionOnlyClasses:['transaction condition/conflict','post-admission registry','watchdog readiness','controller start']},
 repair:{closedPhaseVocabulary:true,admissionAuthConditionOtherSeparated:true,rawExceptionAndSecretRedaction:true,unknownErrorsRemainGeneric:true,
  awsPermissionsChanged:false,budgetChanged:false,concurrencyChanged:false},
 qualification:{typescriptBuild:'PASS',fullInfraTests:'2365/2365 PASS',cdkSynth:'PASS',hardenedAdaptiveHost:'PASS',networkDisabledPilotReplay:'PASS',
  exactLocalTransaction:'PASS',exactIamSimulation:'PASS',freshReadOnlySafetyGates:'PASS_EXCEPT_LEDGER_HEADROOM'},
 ledgerBlocker:preflight.ledger,awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic);
const policyFiles=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
 .map(name=>`artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-live-policy-baseline/${name}.before.redacted.json`);
const sourcePaths=['infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-launch-host.ts','infra/bin/adaptive-host.ts','python/adaptive_rho/adaptive_host_ric.py',
 'infra/test/adaptive-launch-host.test.ts','infra/test/fixtures/adaptive-launch.ts','infra/test/adaptive-launch-coordinator.test.ts','python/tests/test_adaptive_host_ric.py',
 'python/scripts/verify_adaptive_host_failure_code.py','infra/scripts/verify-adaptive-host-package.ts','infra/scripts/diagnose-adaptive-admission-transaction-local.ts',
 'infra/scripts/diagnose-adaptive-admission-prewrite-readonly.ts','infra/scripts/diagnose-adaptive-admission-iam-readonly.ts','infra/scripts/capture-adaptive-launch-phase-recovery-preflight.ts',
 'infra/scripts/prepare-adaptive-launch-phase-diagnostic-recovery.ts',terminalPath,priorDiagnosticPath,capturePath,fixturePath,localTransactionPath,iamPath,preflightPath,
 verificationPath,validatorPath,materializationPath,bindingPath,packetPath,...policyFiles];
const inventory={schemaVersion:'research-fast-path.adaptive-admission-phase-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory),qualifiedPacketHash=sha(packetBytes);
const proposal={schemaVersion:'research-fast-path.adaptive-admission-phase-diagnostic-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},
 conditionalLedgerRepair:{table:'adaptive-rho-dev-control-metadata',pk:'MONTH#2026-11',sk:'EXECUTION_RESERVATIONS',oldCapMicroUsd:16000000,newCapMicroUsd:17000000,
  requiredReservedMicroUsd:15784800,update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-admission-phase-diagnostic-20261118',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ledgerWritesMaximum:1,ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
  launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,
  operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['conditional exact ledger cap repair followed by exact readback','fresh read-only preflight after ledger repair','exact digest readback for two images',
  'strict two-view review before each ExecuteChangeSet','final cross-plane qualification','exact 40/8 TEST lineage replay','shared rate ID and recomputed parentRegistrationIdentityHash',
  'exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,monthlyInternalCapMicroUsd:17000000,combinedReservationMaximumMicroUsd:999440,exactCampaignReservationMicroUsd:789240,
  adaptiveChildMicroUsd:167000,maximumConcurrentWorkers:2,approvalValiditySeconds:604800,runtimeWindowSeconds:3600,windowLeadSeconds:1200,
  minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.adaptive-admission-phase-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,
 sourceInventoryHash,diagnosticEvidenceHash,iamDiagnosticSha256:sha(bytes(iamPath)),localTransactionSha256:sha(bytes(localTransactionPath)),preflightBlockerSha256:sha(bytes(preflightPath)),
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю діагностику failed campaign \`${failedCampaign}\`: exact 40/8 source preparation і read-only replay до admission transaction пройшли; exact transaction на DynamoDB Local пройшла; live inline policy SimulateCustomPolicy дозволила 6/6 потрібних action/key cases і відхилила 2/2 foreign cases. Permissions boundary та attached managed policies у adaptive-launch role відсутні. Тому IAM actions/resources не розширювати. Production exception була замаскована; repair додає лише bounded non-sensitive phase classification і розрізняє admission auth/condition/other, не розкриваючи payload, credentials або raw exception.\n\nПриймаю full build/test 2365/2365, CDK synth, hardened single-platform adaptive-host verification, network-disabled replay та fresh read-only safety preflight. Єдиний preflight blocker — internal November ledger: reserved 15784800, cap 16000000, exact new reservation 789240.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd з 16000000 на 17000000, лише якщо reserved_micro_usd = 15784800 і cap_micro_usd = 16000000. Reserved value не змінювати. AWS Budget залишається максимум $15. Після exact readback і повторного fresh preflight дозволяю одним durable запуском опублікувати максимум два immutable images — repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\` — та виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох наявних campaign-scoped managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПісля final cross-plane qualification дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation — максимум 999440 microUSD, exact planned reservation — 789240 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2; runtime window — 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive-ити, не refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain AWS call — лише read-only reconciliation. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,iamDiagnosticSha256:sha(bytes(iamPath)),localTransactionSha256:sha(bytes(localTransactionPath)),
 preflightBlockerSha256:sha(bytes(preflightPath)),directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
