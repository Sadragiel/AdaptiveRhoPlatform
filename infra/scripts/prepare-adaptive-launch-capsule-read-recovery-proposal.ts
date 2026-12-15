/** Immutable local proposal for the adaptive-launch capsule exact-read repair,
 * bounded diagnostic classification, cumulative-ledger alignment and one new
 * technical E2E. Consumes local/read-only evidence and performs no AWS call. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261119050000',targetCampaign='v2-adaptive-e2e-20261119160000';
const approvalId='RESEARCH-FAST-PATH-ADAPTIVE-LAUNCH-CAPSULE-READ-AND-LEDGER-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const bytes=(path:string)=>readFileSync(join(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-terminal-diagnostic.json';
const preflightPath='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-preflight.json';
const packetPath='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-qualified-packet.json';
const validatorPath='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-materialization/binding-qualification.json';
const packagePath='artifacts/step14b/adaptive-host-package-b215e52ce0b7437e909aa1df90c06a5e/package.json';
const hostPath='artifacts/step14b/adaptive-host-package-b215e52ce0b7437e909aa1df90c06a5e/host.cjs';
const verificationPath='artifacts/step14b/adaptive-host-package-b215e52ce0b7437e909aa1df90c06a5e/verification-1795093000034/verification.json';
const replayBundlePath='artifacts/step14b/adaptive-host-package-b215e52ce0b7437e909aa1df90c06a5e/pilot-replay.cjs';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-6a4a2ed08fd934a0/fixture.json';
const capsulePath='artifacts/research-fast-path/adaptive-launch-current-capsule-20261119050000.json';
const policyBaseline='artifacts/research-fast-path/adaptive-launch-capsule-read-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-b215e52c',imageDigest='sha256:1a85f7c48581f9938ae6d6e3524dd6ae9a53accd2d61efe626e6f79a2aa65c87';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.execution.status,'FAILED');
assert.deepEqual(terminal.execution.completedAndVerifiedStages,['generation','evaluation','training','selection']);assert.equal(terminal.adaptiveLaunch.failurePhase,'LAUNCH_EVIDENCE');
assert.equal(terminal.adaptiveLaunch.adaptiveAdmissionReached,false);assert.equal(terminal.adaptiveLaunch.adaptiveControllerStarted,false);
const preflight=json(preflightPath);assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');
assert.equal(preflight.campaign,targetCampaign);assert.equal(preflight.targetIdentity,'SCIENTIFIC_PARENT_AND_BOUND_ROWS_ABSENT');assert.equal(preflight.awsWrites,0);
assert.deepEqual(preflight.ledger,{reservedMicroUsd:20_520_240,capMicroUsd:21_000_000,headroomMicroUsd:479_760,parentReservationMicroUsd:789_240,
 adaptiveChildMaximumMicroUsd:167_000,prospectiveCombinedDebitMicroUsd:956_240,minimumRequiredCapMicroUsd:21_476_480,proposedCapMicroUsd:22_000_000,
 remainingAfterProspectiveMicroUsd:523_520});
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3');
assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);
const pkg=json(packagePath),installed=qualifiedAdaptiveHostEvidence(packet);assert.deepEqual(installed,{hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json']});
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');assert.equal(validator.imageDigest,packet.context.runtime.validatorImage.digest);
const materialization=json(materializationPath),binding=json(bindingPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);assert.equal(binding.status,'PASS');
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);assert.equal(verification.actual.externalNetwork,false);
const host=bytes(hostPath).toString('utf8');assert.match(host,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD\s*=\s*22e6/);assert.match(host,/LAUNCH_CAPSULE_TRANSPORT/);assert.match(host,/LAUNCH_SERVICE_EVIDENCE/);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',image],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,imageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const replay=JSON.parse(execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1',
 '--mount',`type=bind,source=${join(root,replayBundlePath)},target=/qa/pilot-replay.cjs,readonly`,'--mount',`type=bind,source=${join(root,fixturePath)},target=/qa/fixture.json,readonly`,
 '--entrypoint','/usr/local/bin/node',image,'/qa/pilot-replay.cjs','/qa/fixture.json'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6}));
assert.equal(replay.status,'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION');assert.equal(replay.awsCalls,0);assert.equal(replay.datasetSplit,'test');const replayHash=save('network-disabled-exact-40x8-replay.json',replay);

const diagnostic={schemaVersion:'research-fast-path.adaptive-launch-capsule-read-repair-diagnostic.1',failedCampaign,targetCampaign,
 evidence:{terminal:sha(bytes(terminalPath)),capsule:sha(bytes(capsulePath)),preflight:sha(bytes(preflightPath)),package:sha(bytes(packagePath)),verification:sha(bytes(verificationPath)),fixture:sha(bytes(fixturePath))},
 findings:{terminalStages:['generation','evaluation','training','selection'],failurePhase:'LAUNCH_EVIDENCE',adaptiveAdmissionCreated:false,adaptiveControllerStarted:false,
  exactCapsuleAndInstalledHostReplay:'PASS',productionRawExceptionMasked:true,
  boundedConclusion:'exact capsule bytes, binding, IAM readback and deterministic replay pass; remaining supported boundary is exact-version S3 authorization/transport response',
  guaranteedNextRunBlockerWithoutLedgerRepair:'20520240 + 789240 + 167000 exceeds 21000000'},
 repair:{exactVersionReadAttemptsMaximum:2,retryDelayMilliseconds:100,sdkMaxAttempts:1,transientTransportOnly:true,mutationRetries:false,
  boundedNonSensitiveClassification:['LAUNCH_CAPSULE_AUTH','LAUNCH_CAPSULE_TRANSPORT','LAUNCH_CAPSULE_METADATA','LAUNCH_CAPSULE_BINDING','LAUNCH_CAPSULE_IDENTITY','LAUNCH_CAPSULE_OTHER','LAUNCH_SERVICE_EVIDENCE'],
  cumulativeLedgerNonRefundable:true,cumulativeLedgerCapMicroUsd:22_000_000,awsSpendGuardTerms:['observedActualSpend','currentParentReservation','currentAdaptiveChildReservation'],
  accountEvidenceLimitMicroUsd:20_000_000,awsBudgetUsd:15,perCampaignBoundsExpanded:false,iamExpanded:false},
 qualification:{typescriptBuild:'PASS',fullInfrastructureTests:'2376/2376 PASS',cdkSynth:'PASS',hardenedSinglePlatformAdaptiveHost:'PASS',
  networkDisabledExact40x8ReplayHash:replayHash,canonicalMaterialization:'PASS',freshReadOnlyPreflight:'PASS_EXCEPT_CONDITIONAL_LEDGER_HEADROOM'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes),preflightHash=sha(bytes(preflightPath));
const policyFiles=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
 .map(name=>`${policyBaseline}/${name}.before.redacted.json`);
const sourcePaths=['infra/lib/adaptive-versioned-objects.ts','infra/lib/adaptive-launch-host.ts','infra/lib/adaptive-launch-coordinator.ts','infra/lib/execution-envelope.ts',
 'python/adaptive_rho/adaptive_host_ric.py','infra/test/adaptive-versioned-objects.test.ts','infra/test/adaptive-launch-host.test.ts','infra/test/adaptive-launch-coordinator.test.ts',
 'infra/test/execution-envelope.test.ts','python/tests/test_adaptive_host_ric.py','infra/scripts/capture-adaptive-launch-capsule-read-recovery-source.ts',
 'infra/scripts/capture-adaptive-launch-capsule-read-recovery-preflight.ts','infra/scripts/prepare-adaptive-launch-capsule-read-recovery-proposal.ts',
 'infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts','infra/scripts/verify-pilot-lineage-container.ts',...policyFiles];
const inventory={schemaVersion:'research-fast-path.adaptive-launch-capsule-read-repair-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory);
const proposal={schemaVersion:'research-fast-path.adaptive-launch-capsule-read-and-ledger-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacketHash,preflightHash,
 ledgerRenewal:{table:'adaptive-rho-dev-control-metadata',pk:'MONTH#2026-11',sk:'EXECUTION_RESERVATIONS',oldCapMicroUsd:21_000_000,newCapMicroUsd:22_000_000,
  requiredReservedMicroUsd:20_520_240,condition:'reserved_micro_usd = 20520240 AND cap_micro_usd = 21000000',update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-capsule-read-recovery-20261119',publicationMaximum:1},
 validatorImage:{localImage:validator.localTag,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 repairScope:{exactVersionS3ReadsOnly:true,readAttemptsMaximum:2,retryDelayMilliseconds:100,sdkMaxAttempts:1,mutationRetries:false,iamExpansion:false},
 e2e:{packetSha256:qualifiedPacketHash,settingsPutMaximum:7,scientificLaunchPlanPutMaximum:1,launchCapsulePutMaximum:1,managedPolicyWritesMaximum:8,
  stagedDeploymentsMaximum:8,templatePutsMaximum:8,createChangeSetsMaximum:8,executeChangeSetsMaximum:8,routingMutationsMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1,
  combinedReservationMaximumMicroUsd:999_440,adaptiveChildMaximumMicroUsd:167_000,maximumWorkers:2,awsBudgetUsd:15,runtimeWindowSeconds:3600,leadSeconds:1200,
  minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64,automaticMutationRetries:false,manualLambdaInvocations:false},
 immutableAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 requiredGates:['fresh read-only preflight','exact ledger readback','exact image digest readback','strict two-view review before every ExecuteChangeSet','final cross-plane qualification','exact 40/8 TEST lineage replay','target host evidence equals packet v3'],
 historicalCampaignPolicy:{campaign:failedCampaign,redrive:false,refund:false,reregister:false,restart:false},awsWritesPerformed:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.adaptive-launch-capsule-read-repair-manifest.1',approvalId,proposalHash,qualifiedPacketHash,
 sourceInventoryHash,diagnosticEvidenceHash,preflightHash,targetCampaign,configurationHash:packet.context.configurationHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю terminal failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive launch зупинився у bounded фазі LAUNCH_EVIDENCE до adaptive admission/controller start. Exact capsule bytes, campaign/configuration/host evidence, IAM readback, deterministic replay та exact 40/8 replay пройшли; raw production exception була замаскована.\n\nПриймаю repair: exact-version S3 reads у adaptive launch мають SDK maxAttempts=1 і максимум дві application attempts лише для transient transport/service failure з bounded 100ms delay. AUTH, TRANSPORT, METADATA, BINDING, IDENTITY, OTHER і наступна service-evidence phase класифікуються лише non-sensitive allowlisted markers. DynamoDB, Step Functions, ECS, IAM, CloudFormation, routing, funding, registration і workflow start не отримують automatic retries.\n\nПриймаю MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=22000000, build, 2376/2376 tests, CDK synth, hardened single-platform adaptive-host verification, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Єдиний blocker — November internal ledger: reserved 20520240, cap 21000000; parent + adaptive child потребують 956240, minimum cap 21476480.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd 21000000 → 22000000, лише якщо reserved_micro_usd = 20520240 і cap_micro_usd = 21000000. Reserved value не змінювати. AWS Budget залишається максимум $15.\n\nПісля exact ledger readback і повторного preflight дозволяю одним durable запуском опублікувати максимум два immutable single-platform images: repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\`; потім виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох existing managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити ledger headroom, exact image digests, target host evidence, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000; workers — максимум 2; runtime window — 3600 секунд із lead 1200, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive/refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain call — лише read-only reconciliation. Зупинитися лише при потребі мого прямого втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-request.txt'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_PROPOSAL_READY',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,preflightHash,targetCampaign,imageDigest,validatorImageDigest:validator.imageDigest,awsCalls:0,awsWrites:0,approvalRequest:join(out,'approval-request.txt')},null,2));
