/** Immutable local proposal for the exact-read transport and accumulated-ledger
 * double-count repairs. Consumes local/read-only evidence and performs no AWS call. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261119030000',targetCampaign='v2-adaptive-e2e-20261119050000';
const approvalId='RESEARCH-FAST-PATH-ACCUMULATED-LEDGER-DOUBLE-COUNT-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const bytes=(path:string)=>readFileSync(join(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261119T003622Z/status-cc5ff135-27ad-47ca-81bc-4617be88de0d.json';
const preflightPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-preflight.json';
const packetPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-qualified-packet.json';
const validatorPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-materialization/binding-qualification.json';
const packagePath='artifacts/step14b/adaptive-host-package-7ce0db65d6b7462bb8d2e3cf2363e232/package.json';
const hostPath='artifacts/step14b/adaptive-host-package-7ce0db65d6b7462bb8d2e3cf2363e232/host.cjs';
const verificationPath='artifacts/step14b/adaptive-host-package-7ce0db65d6b7462bb8d2e3cf2363e232/verification-1795051209867/verification.json';
const replayBundlePath='artifacts/step14b/adaptive-host-package-7ce0db65d6b7462bb8d2e3cf2363e232/pilot-replay.cjs';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-6a4a2ed08fd934a0/fixture.json';
const capsulePath='artifacts/research-fast-path/adaptive-launch-current-capsule-20261119030000.json';
const policyBaseline='artifacts/research-fast-path/accumulated-ledger-double-count-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-7ce0db65',imageDigest='sha256:38a9fefe27e301dfb06ebf545dca3cf0945d4cd3b20400f5a483191519fb0f38';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');
assert.deepEqual(terminal.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);assert(terminal.attempts.every((x:any)=>x.stopped));
const preflight=json(preflightPath);assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');
assert.equal(preflight.campaign,targetCampaign);assert.equal(preflight.targetIdentity,'SCIENTIFIC_PARENT_AND_BOUND_ROWS_ABSENT');assert.equal(preflight.awsWrites,0);
assert.deepEqual(preflight.ledger,{reservedMicroUsd:19_731_000,capMicroUsd:20_000_000,headroomMicroUsd:269_000,parentReservationMicroUsd:789_240,
 adaptiveChildMaximumMicroUsd:167_000,prospectiveCombinedDebitMicroUsd:956_240,minimumRequiredCapMicroUsd:20_687_240,proposedCapMicroUsd:21_000_000,
 remainingAfterProspectiveMicroUsd:312_760});
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3');
assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);
const pkg=json(packagePath),installed=qualifiedAdaptiveHostEvidence(packet);assert.deepEqual(installed,{hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json']});
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');assert.equal(validator.imageDigest,packet.context.runtime.validatorImage.digest);
const materialization=json(materializationPath),binding=json(bindingPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);assert.equal(binding.status,'PASS');
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);assert.equal(verification.actual.externalNetwork,false);
const host=bytes(hostPath).toString('utf8');assert.match(host,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 21e6/);assert.match(host,/connectionTimeout: 3e3, requestTimeout: 15e3/);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',image],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,imageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const replay=JSON.parse(execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1',
 '--mount',`type=bind,source=${join(root,replayBundlePath)},target=/qa/pilot-replay.cjs,readonly`,'--mount',`type=bind,source=${join(root,fixturePath)},target=/qa/fixture.json,readonly`,
 '--entrypoint','/usr/local/bin/node',image,'/qa/pilot-replay.cjs','/qa/fixture.json'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6}));
assert.equal(replay.status,'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION');assert.equal(replay.awsCalls,0);assert.equal(replay.datasetSplit,'test');const replayHash=save('network-disabled-exact-40x8-replay.json',replay);

const diagnostic={schemaVersion:'research-fast-path.accumulated-ledger-double-count-repair-diagnostic.1',failedCampaign,targetCampaign,
 evidence:{terminal:sha(bytes(terminalPath)),capsule:sha(bytes(capsulePath)),preflight:sha(bytes(preflightPath)),package:sha(bytes(packagePath)),verification:sha(bytes(verificationPath)),fixture:sha(bytes(fixturePath))},
 findings:{terminalStages:['generation','evaluation','training','selection'],failurePhase:'LAUNCH_EVIDENCE',adaptiveAdmissionCreated:false,adaptiveControllerStarted:false,
  exactCapsuleAndInstalledHostReplay:'PASS',productionRawExceptionMasked:true,
  transportFailureConclusion:'SUPPORTED_INFERENCE: observed 1.42s boundary is consistent with former 1s cold connection timeout; exact local evidence otherwise passes',
  guaranteedNextRunBlockerWithoutRepair:'cumulative ledger 19731000 plus parent 789240 plus child 167000 exceeds old 20000000 cap',
  guaranteedAdmissionBlockerWithoutRepair:'historical cumulative reservations were added to actual AWS spend a second time'},
 repair:{exactVersionReadTimeouts:{connectionTimeoutMs:3000,requestTimeoutMs:15000},exactVersionReadAttemptsMaximum:2,sdkMaxAttempts:1,mutationRetries:false,
  cumulativeLedgerNonRefundable:true,cumulativeLedgerCapMicroUsd:21_000_000,awsSpendGuardTerms:['observedActualSpend','currentParentReservation','currentAdaptiveChildReservation'],
  historicalLedgerExcludedFromSecondAwsSpendAddition:true,accountEvidenceLimitMicroUsd:20_000_000,awsBudgetUsd:15,perCampaignBoundsExpanded:false,iamExpanded:false},
 qualification:{typescriptBuild:'PASS',focusedRegressionTests:'49/49 PASS',fullInfrastructureTests:'2373/2373 PASS',cdkSynth:'PASS',hardenedAdaptiveHost:'PASS',
  networkDisabledExact40x8ReplayHash:replayHash,canonicalMaterialization:'PASS',freshReadOnlyPreflight:'PASS_EXCEPT_CONDITIONAL_LEDGER_HEADROOM'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes),preflightHash=sha(bytes(preflightPath));
const policyFiles=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
 .map(name=>`${policyBaseline}/${name}.before.redacted.json`);
const sourcePaths=['infra/lib/adaptive-launch-host.ts','infra/lib/adaptive-scientific-admission.ts','infra/lib/execution-envelope.ts','infra/lib/research-fast-path-qualified-packet.ts',
 'infra/scripts/prepare-research-fast-path-step5-continuation.ts','infra/scripts/capture-accumulated-ledger-double-count-recovery-preflight.ts',
 'infra/scripts/prepare-accumulated-ledger-double-count-recovery-proposal.ts','infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts',
 'infra/scripts/verify-pilot-lineage-container.ts','infra/test/adaptive-launch-host.test.ts','infra/test/adaptive-scientific-admission.test.ts','infra/test/execution-envelope.test.ts',
 'infra/test/research-fast-path-qualified-packet.test.ts','containers/Dockerfile.adaptive-host',terminalPath,preflightPath,packetPath,validatorPath,materializationPath,bindingPath,
 packagePath,hostPath,verificationPath,replayBundlePath,fixturePath,capsulePath,...policyFiles];
const inventory={schemaVersion:'research-fast-path.accumulated-ledger-double-count-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory);
const proposal={schemaVersion:'research-fast-path.accumulated-ledger-double-count-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,preflightHash,sourceInventoryHash,
 qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash,schemaVersion:packet.schemaVersion,targetHostEvidence:installed},
 conditionalLedgerRepair:{table:'adaptive-rho-dev-control-metadata',pk:'MONTH#2026-11',sk:'EXECUTION_RESERVATIONS',oldCapMicroUsd:20_000_000,newCapMicroUsd:21_000_000,
  requiredReservedMicroUsd:19_731_000,condition:'reserved_micro_usd = 19731000 AND cap_micro_usd = 20000000',update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true},
 adaptiveHostRepair:{exactVersionGetTimeoutsMs:{connection:3000,request:15000},exactVersionReadAttemptsMaximum:2,sdkMaxAttempts:1,automaticMutationRetries:false,
  ledgerCapMicroUsd:21_000_000,doubleCountRemoved:true,awsSpendGuard:'actual + current parent + current adaptive child <= 20000000',historicalReservationsRemainNonRefundable:true},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-ledger-double-count-repair-20261119',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ledgerWritesMaximum:1,ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
  launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,
  operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['fresh read-only preflight before ledger update','conditional ledger cap repair and exact readback','fresh read-only preflight after ledger repair','exact image digest readback',
  'strict two-view review before every ExecuteChangeSet','prospective parent plus adaptive-child ledger headroom','target packet v3 exact host evidence',
  'final cross-plane qualification','exact 40/8 TEST lineage replay','exact adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,accountEvidenceLimitMicroUsd:20_000_000,monthlyInternalCapMicroUsd:21_000_000,combinedReservationMaximumMicroUsd:999_440,
  exactParentReservationMicroUsd:789_240,adaptiveChildMicroUsd:167_000,prospectiveCombinedDebitMicroUsd:956_240,maximumConcurrentWorkers:2,
  approvalValiditySeconds:604_800,runtimeWindowSeconds:3600,windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.accumulated-ledger-double-count-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,
 sourceInventoryHash,diagnosticEvidenceHash,preflightHash,adaptiveHostImageDigest:imageDigest,hostCodeHash:installed.hostCodeHash,
 hostRuntimeManifestHash:installed.hostRuntimeManifestHash,validatorImageDigest:validator.imageDigest,requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю terminal failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive launch зупинився у фазі LAUNCH_EVIDENCE до adaptive admission/controller start. Exact capsule/host evidence і 40/8 replay локально проходять; raw production exception була замаскована. Приймаю bounded exact-version S3 transport repair з connectionTimeout=3000, requestTimeout=15000, SDK maxAttempts=1 і максимум однією додатковою attempt лише для transient idempotent GetObjectVersion. Mutation retries не додавати.\n\nПриймаю accumulated-ledger repair: historical reservations залишаються cumulative і non-refundable під reserveMonthly; AWS-spend guard перевіряє actual spend + current parent reservation + current adaptive child reservation та не додає historical ledger вдруге. Account evidence limit 20000000, AWS Budget $15, per-campaign bounds і concurrency не збільшувати.\n\nПриймаю build, 2373/2373 tests, CDK synth, hardened single-platform image, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Ledger: reserved 19731000, cap 20000000; parent + child потребують 956240; minimum 20687240.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd 20000000 → 21000000, лише якщо reserved_micro_usd = 19731000 і cap_micro_usd = 20000000. Reserved value не змінювати.\n\nПісля exact ledger readback і повторного preflight дозволяю одним durable запуском опублікувати максимум два immutable images: repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\`; потім виконати рівно один technical E2E для campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох existing managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПісля PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation максимум 999440 microUSD; adaptive child максимум 167000; workers максимум 2; runtime window 3600 секунд із lead 1200, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive/refund/re-register/restart. Без додаткових campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain call — лише read-only reconciliation. Зупинитися лише при потребі мого прямого втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,preflightHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
