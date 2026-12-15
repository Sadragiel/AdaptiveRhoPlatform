/** Immutable local proposal for exact monthly-cap/runtime alignment repair. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261118190000',targetCampaign='v2-adaptive-e2e-20261118210000';
const approvalId='RESEARCH-FAST-PATH-MONTHLY-CAP-RUNTIME-ALIGNMENT-REPAIR-AND-E2E-20261118';
const out=join(root,'artifacts/research-fast-path/adaptive-monthly-cap-runtime-alignment-repair-20261118-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const bytes=(path:string)=>readFileSync(join(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261118T172357Z/status-05fd9723-14cf-4a92-ac7d-2fae2d99524a.json';
const priorProposalPath='artifacts/research-fast-path/adaptive-launch-phase-classification-20261118-proposal/proposal.json';
const preflightPath='artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-preflight.json';
const oldHostPath='artifacts/step14b/adaptive-host-package-2091511f72004e1e86cf0935e8dc8f90/host.cjs';
const oldVerificationPath='artifacts/step14b/adaptive-host-package-2091511f72004e1e86cf0935e8dc8f90/verification-1795018866509/verification.json';
const newHostPath='artifacts/step14b/adaptive-host-package-6df3d9a0fb144eaa9ce1ac1e7861d4ec/host.cjs';
const newVerificationPath='artifacts/step14b/adaptive-host-package-6df3d9a0fb144eaa9ce1ac1e7861d4ec/verification-1795025014457/verification.json';
const validatorPath='artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-materialization/binding-qualification.json';
const packetPath='artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-qualified-packet-v2.json';
const newImage='adaptive-rho-adaptive-host:local-6df3d9a0',newImageDigest='sha256:e75e06ef11310286e571cef7288871a36111e82c3df3974dc340b3867f419c57';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');assert.deepEqual(terminal.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);
const priorProposal=json(priorProposalPath);assert.equal(priorProposal.targetCampaign,failedCampaign);assert.equal(priorProposal.repairedAdaptiveHostImage.digest,'sha256:31d1fa1926946ce0682e8c1a03ec29e0472e3940a637cfc44386663e345c3bca');
const preflight=json(preflightPath);assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');assert.equal(preflight.targetIdentity,'ABSENT');assert.equal(preflight.awsWrites,0);
assert.deepEqual(preflight.ledger,{reservedMicroUsd:16574040,capMicroUsd:17000000,headroomMicroUsd:425960,parentReservationMicroUsd:789240,
 adaptiveChildMaximumMicroUsd:167000,prospectiveCombinedDebitMicroUsd:956240,deficitMicroUsd:530280,minimumRequiredCapMicroUsd:17530280,proposedCapMicroUsd:18000000});
const oldHost=bytes(oldHostPath).toString('utf8'),newHost=bytes(newHostPath).toString('utf8');
assert.match(oldHost,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 16e6;/);assert.doesNotMatch(oldHost,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = (?:17|18)e6;/);
assert.match(newHost,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 18e6;/);assert.doesNotMatch(newHost,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 17e6;/);
const oldVerification=json(oldVerificationPath);assert.equal(oldVerification.imageId,priorProposal.repairedAdaptiveHostImage.digest);
const newVerification=json(newVerificationPath);assert.equal(newVerification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(newVerification.imageId,newImageDigest);assert.equal(newVerification.actual.externalNetwork,false);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',newImage],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,newImageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');
const materialization=json(materializationPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);
const binding=json(bindingPath);assert.equal(binding.status,'PASS');
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(packet.context.campaignId,targetCampaign);
assert.equal(packet.adaptive?.platformImageDigest,newImageDigest);assert.equal(packet.context.runtime.validatorImage.digest,validator.imageDigest);

const diagnostic={schemaVersion:'research-fast-path.monthly-cap-runtime-alignment-diagnostic.1',failedCampaign,targetCampaign,
 terminalEvidenceSha256:sha(bytes(terminalPath)),priorProposalSha256:sha(bytes(priorProposalPath)),preflightEvidenceSha256:sha(bytes(preflightPath)),
 findings:{failureBoundary:'after generation/evaluation/training/selection and before adaptive admission/controller start',
  deployedAdaptiveHostDigest:priorProposal.repairedAdaptiveHostImage.digest,deployedRuntimeMaximumMonthlyCapMicroUsd:16000000,liveLedgerCapMicroUsd:17000000,
  liveReservedMicroUsd:16574040,deterministicMismatch:true,adaptiveDebitObserved:false,adaptiveControllerStartObserved:false},
 rootCause:'the approved adaptive-host bundle was compiled with MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=16000000 and deterministically rejected the live 17000000 ledger cap',
 repair:{sourceMaximumMonthlyCapMicroUsd:18000000,rebuiltAdaptiveHostDigest:newImageDigest,prospectivePrewriteCheckIncludesParentAndAdaptiveChild:true,
  parentReservationMicroUsd:789240,adaptiveChildMaximumMicroUsd:167000,prospectiveCombinedDebitMicroUsd:956240,minimumRequiredCapMicroUsd:17530280,
  proposedMonthlyCapMicroUsd:18000000,awsBudgetUsdUnchanged:15,perCampaignBoundsUnchanged:true,concurrencyUnchanged:true},
 qualification:{typescriptBuild:'PASS',fullInfraTests:'2365/2365 PASS',cdkSynth:'PASS',hardenedAdaptiveHost:'PASS',networkDisabledAdaptiveHost:'PASS',
  campaignValidatorNetworkDisabledReplay:'PASS',canonicalMaterialization:'PASS',freshReadOnlySafetyGates:'PASS_EXCEPT_LEDGER_HEADROOM'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic);
const policyFiles=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
 .map(name=>`artifacts/research-fast-path/adaptive-monthly-cap-runtime-recovery-20261118-live-policy-baseline/${name}.before.redacted.json`);
const sourcePaths=['infra/lib/execution-envelope.ts','infra/test/execution-envelope.test.ts','infra/scripts/capture-adaptive-monthly-cap-runtime-alignment-preflight.ts',
 'infra/scripts/prepare-adaptive-monthly-cap-runtime-alignment-proposal.ts','infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts',
 'python/scripts/verify_adaptive_host_container.py','containers/Dockerfile.adaptive-host',terminalPath,priorProposalPath,preflightPath,oldHostPath,oldVerificationPath,newHostPath,
 newVerificationPath,validatorPath,materializationPath,bindingPath,packetPath,...policyFiles];
const inventory={schemaVersion:'research-fast-path.monthly-cap-runtime-alignment-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory),qualifiedPacketHash=sha(packetBytes);
const proposal={schemaVersion:'research-fast-path.monthly-cap-runtime-alignment-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},
 conditionalLedgerRepair:{table:'adaptive-rho-dev-control-metadata',pk:'MONTH#2026-11',sk:'EXECUTION_RESERVATIONS',oldCapMicroUsd:17000000,newCapMicroUsd:18000000,
  requiredReservedMicroUsd:16574040,update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:newImage,digest:newImageDigest,remoteTag:'step14b-adaptive-host-monthly-cap-runtime-alignment-20261118',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ledgerWritesMaximum:1,ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
  launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,
  operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['conditional exact ledger cap repair followed by exact readback','fresh read-only preflight after ledger repair',
  'prospective parent plus adaptive-child monthly-ledger headroom before the first write','exact digest readback for both images','strict two-view review before every ExecuteChangeSet',
  'final cross-plane qualification','exact 40/8 TEST lineage replay','shared rate ID and recomputed parentRegistrationIdentityHash',
  'exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,monthlyInternalCapMicroUsd:18000000,combinedReservationMaximumMicroUsd:999440,exactParentReservationMicroUsd:789240,
  adaptiveChildMicroUsd:167000,prospectiveCombinedDebitMicroUsd:956240,maximumConcurrentWorkers:2,approvalValiditySeconds:604800,runtimeWindowSeconds:3600,
  windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.monthly-cap-runtime-alignment-repair-manifest.1',approvalId,proposalHash,qualifiedPacketHash,
 sourceInventoryHash,diagnosticEvidenceHash,preflightEvidenceSha256:sha(bytes(preflightPath)),adaptiveHostImageDigest:newImageDigest,validatorImageDigest:validator.imageDigest,
 requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю доведену причину failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive-host image був скомпільований з MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=16000000 і детерміновано відхилив live ledger cap 17000000 до adaptive admission/controller start. Adaptive child debit не відбувся.\n\nПриймаю repair до 18000000, prospective pre-write check одночасно для parent reservation 789240 і adaptive child 167000 microUSD, full build/test 2365/2365, CDK synth, hardened network-disabled adaptive-host verification, campaign-bound validator replay, canonical materialization та fresh read-only preflight. Єдиний blocker — November internal ledger: reserved 16574040, cap 17000000; для нового parent + adaptive child потрібно 956240, minimum cap 17530280.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd з 17000000 на 18000000, лише якщо reserved_micro_usd = 16574040 і cap_micro_usd = 17000000. Reserved value не змінювати. AWS Budget залишається максимум $15.\n\nПісля exact ledger readback і повторного fresh preflight дозволяю одним durable запуском опублікувати максимум два immutable images — repaired adaptive-host \`${newImageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\` — та виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох наявних campaign-scoped managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити prospective parent + adaptive-child ledger headroom, exact image digests, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2; runtime window — 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive-ити, не refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM action/resource expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain AWS call — лише read-only reconciliation. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,
 preflightEvidenceSha256:sha(bytes(preflightPath)),adaptiveHostImageDigest:newImageDigest,validatorImageDigest:validator.imageDigest,
 directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
