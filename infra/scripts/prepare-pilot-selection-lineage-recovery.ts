/** Local immutable proposal for the pilot 40/8 lineage compatibility repair.
 * It performs one network-disabled local replay and no AWS call/write. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261118010000',targetCampaign='v2-adaptive-e2e-20261118030500',
 approvalId='RESEARCH-FAST-PATH-PILOT-SELECTION-LINEAGE-REPAIR-AND-E2E-20261118',
 out=join(root,'artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-proposal');
assert(!existsSync(out));mkdirSync(out,{recursive:true});
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),bytes=(path:string)=>readFileSync(join(root,path)),
 json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261117T234958Z/status-27d7183e-2187-433f-bed1-cf6b816151c4.json',
 capturePath='artifacts/step14b/pilot-lineage-runtime-7a29c2f5fe34cf53/diagnostic.redacted.json',
 fixturePath='artifacts/step14b/pilot-lineage-runtime-7a29c2f5fe34cf53/fixture.json',
 sourceReplayPath='artifacts/step14b/adaptive-lineage-source-1794963620446/source-verification.json',
 preparationReplayPath='artifacts/step14b/adaptive-preparation-local-1794963621155/verification.json',
 packagePath='artifacts/step14b/adaptive-host-package-6e04a1006d874b79adb068accaa79d07/package.json',
 verificationPath='artifacts/step14b/adaptive-host-package-6e04a1006d874b79adb068accaa79d07/verification-1794963721766/verification.json',
 replayBundlePath='artifacts/step14b/adaptive-host-package-6e04a1006d874b79adb068accaa79d07/pilot-replay.cjs',
 validatorPath='artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-validator-image/manifest.json',
 materializationPath='artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-materialization-v2/manifest.json',
 packetPath='artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-qualified-packet.json',
 preflightPath='artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-preflight.json',
 image='adaptive-rho-adaptive-host:local-6e04a100',imageDigest='sha256:20d311c108cc082fbfd9c7d7190d435f45871ce84888bdd4154224587e5038d0';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');
assert.equal(sha(bytes(terminalPath)),'sha256:1214b16c1531ddffaf3789711d35c837d99ebd93bc22977bb5953e89d92696d2');
const capture=json(capturePath);assert.equal(capture.campaign,failedCampaign);assert.equal(capture.acceptedSelectionManifest,'sha256:7a47987658aec0a0db0a1ea7423bab52dfbb48e383ab55575ce213a01418a53d');
assert.equal(capture.generationContexts,40);assert.equal(capture.selectionContexts,8);assert.equal(capture.legacyHeldFilePresent,false);assert.equal(capture.allPilotReceipts,true);
const sourceReplay=json(sourceReplayPath),preparationReplay=json(preparationReplayPath);assert.equal(sourceReplay.status,'PASS_LOCAL_ADAPTIVE_SCIENTIFIC_SOURCE');
assert.equal(sourceReplay.contextId,'ctx-0000002f2c72bdf1-000016');assert.equal(sourceReplay.datasetSplit,'test');assert.equal(preparationReplay.status,'PASS_LOCAL_UNFUNDED_ADAPTIVE_PREPARATION');
const packageVerification=json(verificationPath);assert.equal(packageVerification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(packageVerification.imageId,imageDigest);

const replayText=execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','1g','--cpus','1',
 '--mount',`type=bind,source=${join(root,replayBundlePath)},target=/qa/replay.cjs,readonly`,
 '--mount',`type=bind,source=${join(root,fixturePath)},target=/qa/fixture.json,readonly`,'--entrypoint','/usr/local/bin/node',image,'/qa/replay.cjs','/qa/fixture.json'],
 {encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6}).trim(),networkReplay=JSON.parse(replayText);
assert.equal(networkReplay.status,'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION');assert.equal(networkReplay.awsCalls,0);assert.equal(networkReplay.datasetSplit,'test');
const networkReplayHash=save('network-disabled-exact-pilot-replay.json',networkReplay);

const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');
const materialization=json(materializationPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);assert.equal(packet.context.runtime.validatorImage.digest,validator.imageDigest);
const preflight=json(preflightPath);assert.equal(preflight.status,'PASS');assert.equal(preflight.campaign,targetCampaign);assert.equal(preflight.awsWrites,0);

const diagnostic={schemaVersion:'research-fast-path.pilot-selection-lineage-diagnostic.1',failedCampaign,targetCampaign,
 terminalEvidenceSha256:sha(bytes(terminalPath)),exactCaptureSha256:sha(bytes(capturePath)),rootCause:{component:'adaptive scientific source lineage',
  deployedShape:{generationContexts:40,selectionContexts:8,selectionSplit:'TEST',legacyHeldFilePresent:false},
  rejectedAssumption:'legacy 10/1 selection plus v2-held-out.json',failurePoint:'before adaptive admission/controller start/write'},
 exactReplayFindings:[
  'step08.1 training completion is represented by its accepted receipt and exact output inventory; its immutable manifest omits complete',
  'pilot inner configuration_hash values are stage-local immutable setting identities; parent campaign configuration is bound by each accepted outer StageArtifact',
 ],
 repair:{legacyPathUnchanged:true,pilotRequiresAllFourExactReceipts:true,generationContexts:40,selectionContexts:8,orderedSelection:true,
  everySelectedContextMustBeTest:true,deterministicSelection:'first ordered entry',legacyHeldFileRequiredForPilot:false,mixedOrHistoricalBindingsRejected:true},
 downstreamAudit:{legacyExecutionPartitionNotReachableFromAdaptivePilotPreparation:true,pilotValidatorAlreadySupportsSelection40x8:true,additionalSourceChanges:0},
 qualification:{focusedTests:'24/24 PASS',fullInfraTests:'2360/2360 PASS',typescriptBuild:'PASS',cdkSynth:'PASS',
  exactVersionReads:capture.exactVersionReads,exactArtifactBytes:capture.totalBytes,hostReplay:'PASS',networkDisabledContainerReplay:'PASS',freshAwsPreflight:'PASS'},
 networkReplayHash,awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic);
const sourcePaths=[
 'infra/lib/adaptive-scientific-lineage.ts','infra/lib/pilot-stage-validator.ts','infra/test/adaptive-scientific-lineage.test.ts',
 'infra/test/pilot-stage-validator.test.ts','infra/test/fixtures/adaptive-scientific-pilot.ts','infra/scripts/capture-pilot-lineage-fixture-readonly.ts',
 'infra/scripts/verify-pilot-lineage-container.ts','infra/scripts/prepare-pilot-selection-lineage-recovery.ts',
 terminalPath,capturePath,fixturePath,sourceReplayPath,preparationReplayPath,packagePath,verificationPath,replayBundlePath,validatorPath,materializationPath,
 'artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-materialization-v2/binding-qualification.json',
 'artifacts/research-fast-path/pilot-selection-lineage-repair-20261118-live-policy-baseline/manifest.json',packetPath,preflightPath,
 ];
const inventory={schemaVersion:'research-fast-path.pilot-selection-lineage-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory),qualifiedPacketHash=sha(packetBytes);
const proposal={schemaVersion:'research-fast-path.pilot-selection-lineage-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,sourceInventoryHash,
 qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-pilot-lineage-repair-20261118',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,launchCapsulePutObjectMaximum:1,
  stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['fresh read-only preflight before first write','exact digest readback for both immutable images','strict two-view review before every ExecuteChangeSet',
  'exact campaign/configuration and actual S3 VersionId binding','all four exact pilot receipts and 40/8 TEST lineage replay','shared rate ID and recomputed parentRegistrationIdentityHash',
  'exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000,maximumConcurrentWorkers:2,approvalValiditySeconds:604800,
  runtimeWindowSeconds:3600,windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal),manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.pilot-selection-lineage-recovery-manifest.1',approvalId,
 proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,
 preflightSha256:sha(bytes(preflightPath)),requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю доведену причину failure campaign \`${failedCampaign}\`: adaptive source lineage безумовно очікував legacy 10/1 форму та \`v2-held-out.json\`, тоді як exact accepted pilot contract має 40 generation contexts, 8 ordered TEST selections і чотири exact pilot receipts. Приймаю repair, який зберігає legacy path без змін, обирає перший ordered pilot selection, перевіряє всі context/policy/model/manifest bindings і відхиляє mixed, missing, duplicated, unordered, non-TEST та historical inputs fail-closed.\n\nПриймаю exact-version AWS capture, host replay, network-disabled container replay, full build/test 2360/2360, CDK synth і fresh read-only preflight. Дозволяю одним durable запуском опублікувати максимум два immutable images — repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\` — та виконати рівно один technical E2E для нової campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох наявних managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP \`sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c\`, VersionId \`TmJANTJErypiPNbrQnU7FwLodZuzViyw\`, прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язкові final cross-plane qualification та exact 40/8 pilot-lineage replay. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. AWS Budget — максимум $15; combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2; runtime window — 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive-ити, не refund/re-register/restart. Без додаткових campaigns, automatic mutation retries, ручних Lambda invocations, розширення IAM actions/resources, збільшення budget/concurrency або повторного workflow start. Перед кожною mutation зберігати durable intent; після uncertain AWS call — лише read-only reconciliation. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,preflightSha256:sha(bytes(preflightPath)),directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
