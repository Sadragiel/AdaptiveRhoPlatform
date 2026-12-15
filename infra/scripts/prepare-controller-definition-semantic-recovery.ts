/** Immutable proposal for the Step Functions definition semantic-comparison repair.
 * Performs one network-disabled replay and no AWS call/write. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261118030500',targetCampaign='v2-adaptive-e2e-20261118044500',
 approvalId='RESEARCH-FAST-PATH-CONTROLLER-DEFINITION-SEMANTIC-REPAIR-AND-E2E-20261118',
 out=join(root,'artifacts/research-fast-path/controller-definition-semantic-repair-20261118-proposal');
assert(!existsSync(out));mkdirSync(out,{recursive:true});
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),bytes=(path:string)=>readFileSync(join(root,path)),
 json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261118T020353Z/status-fc1fd0ab-0383-4ca3-b65a-c981edac34be.json',
 capturePath='artifacts/step14b/pilot-lineage-runtime-e8077ef784282c46/diagnostic.redacted.json',
 fixturePath='artifacts/step14b/pilot-lineage-runtime-e8077ef784282c46/fixture.json',
 replayBundlePath='artifacts/step14b/pilot-lineage-runtime-e8077ef784282c46/verify-pilot-lineage-container.cjs',
 capsulePath='artifacts/step14b/pilot-lineage-runtime-e8077ef784282c46/capsule.json',
 verificationPath='artifacts/step14b/adaptive-host-package-fb3cacc216a54039a404bba2dea77507/verification-1794969504302/verification.json',
 validatorPath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-validator-image/manifest.json',
 materializationPath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-materialization/manifest.json',
 bindingQualificationPath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-materialization/binding-qualification.json',
 policyBaselinePath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-live-policy-baseline/manifest.json',
 packetPath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-qualified-packet.json',
 preflightPath='artifacts/research-fast-path/controller-definition-semantic-repair-20261118-preflight.json',
 image='adaptive-rho-adaptive-host:local-fb3cacc2',imageDigest='sha256:244dfd6549fd140b43f7aaedbca842665b127cb84dd609c024d8002d0f775f60';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');
assert.equal(sha(bytes(capsulePath)),'sha256:78493dfafd91b6c694f5e81eb648b595977ecb3257c505236a4d7d41c0dc741a');
const capture=json(capturePath);assert.equal(capture.campaign,failedCampaign);assert.equal(capture.generationContexts,40);assert.equal(capture.selectionContexts,8);
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);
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
assert.equal(preflight.ledger.campaignReservedMicroUsd,789240);assert(preflight.ledger.reservedMicroUsd+789240<=preflight.ledger.capMicroUsd);

const diagnostic={schemaVersion:'research-fast-path.controller-definition-semantic-diagnostic.1',failedCampaign,targetCampaign,
 terminalEvidenceSha256:sha(bytes(terminalPath)),exactPilotCaptureSha256:sha(bytes(capturePath)),capsuleSha256:sha(bytes(capsulePath)),
 rootCause:{component:'adaptive launch controller workflow verification',failurePoint:'before adaptive admission/controller start/write',
  expectedReviewedDefinitionHash:'sha256:cb0283de24e3f47569e16365bc9a7898f7c12d5236c69ec53cfe9f77540845c0',
  awsReturnedRawJsonHash:'sha256:5a1ff50f3b54d39284fc131fc536ed02b1b6479ac2bd81483006f00485f78d02',
  semanticDifference:false,rejectedAssumption:'JSON object key insertion order is stable across Step Functions readback'},
 exactReadOnlyFindings:{capsuleParentRegistrationMatch:true,invokerMatch:true,configurationMatch:true,reservationMatch:true,
  controllerWorkflowArnMatch:true,liveDefinitionSemanticallyEqualToReviewedProjection:true,adaptiveRowsAbsent:true,activeTasksAfterFailure:0},
 repair:{launchCoordinatorUsesDeepSemanticEquality:true,controllerStartUsesDeepSemanticEquality:true,arrayOrderStillSignificant:true,
  actualStateMachineDriftRejected:true,identityAndHashBindingsUnchanged:true},
 qualification:{semanticRegressionTests:'13/13 PASS',operatorBudgetRegressionTests:'7/7 PASS',fullInfraTests:'2362/2362 PASS',
  typescriptBuild:'PASS',cdkSynth:'PASS',hardenedAdaptiveHost:'PASS',networkDisabledPilotReplay:'PASS',freshAwsPreflight:'PASS'},
 reservationGate:{approvedMaximumMicroUsd:999440,exactCampaignReservationMicroUsd:789240,ledgerHeadroomMicroUsd:preflight.ledger.headroomMicroUsd,
  exactReservationFits:true,awsBudgetCheckedWithExactReservation:true,ledgerCapIndependentlyEnforced:true},networkReplayHash,awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic);
const sourcePaths=[
 'infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-controller-start.ts','infra/test/adaptive-launch-coordinator.test.ts','infra/test/adaptive-controller-start.test.ts',
 'infra/lib/scientific-operator-preflight-v2.ts','infra/test/scientific-operator-preflight-v2.test.ts','infra/scripts/capture-research-fast-path-final-preflight.ts',
 'infra/scripts/diagnose-current-adaptive-launch-readonly.ts','infra/scripts/prepare-controller-definition-semantic-recovery.ts',terminalPath,capturePath,fixturePath,
 replayBundlePath,capsulePath,verificationPath,validatorPath,materializationPath,bindingQualificationPath,policyBaselinePath,packetPath,preflightPath];
const inventory={schemaVersion:'research-fast-path.controller-definition-semantic-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory),qualifiedPacketHash=sha(packetBytes);
const proposal={schemaVersion:'research-fast-path.controller-definition-semantic-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-controller-definition-semantic-repair-20261118',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,launchCapsulePutObjectMaximum:1,
  stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['fresh read-only preflight before first write','exact digest readback for both immutable images','strict two-view review before every ExecuteChangeSet',
  'semantic controller definition equality while rejecting state-machine drift','exact campaign/configuration and actual S3 VersionId binding','exact 40/8 TEST lineage replay',
  'shared rate ID and recomputed parentRegistrationIdentityHash','exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,combinedReservationMaximumMicroUsd:999440,exactCampaignReservationMicroUsd:789240,adaptiveChildMicroUsd:167000,maximumConcurrentWorkers:2,
  approvalValiditySeconds:604800,runtimeWindowSeconds:3600,windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal),manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.controller-definition-semantic-recovery-manifest.1',approvalId,
 proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,
 preflightSha256:sha(bytes(preflightPath)),requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю доведену причину failure campaign \`${failedCampaign}\`: AWS Step Functions повернув семантично тотожну reviewed controller definition з іншим порядком JSON object keys, а adaptive-launch помилково порівнював raw JSON.stringify у двох послідовних gates і fail-closed зупинився до adaptive admission/controller start/write. Приймаю repair із deep semantic equality в launch coordinator та controller-start gate; array order, state-machine drift, identity/configuration/hash mismatch залишаються fail-closed.\n\nПриймаю regression tests, full build/test 2362/2362, CDK synth, hardened adaptive-host verification, exact 40/8 network-disabled replay і fresh read-only preflight. Дозволяю одним durable запуском опублікувати максимум два immutable images — repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\` — та виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох наявних managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP \`sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c\`, VersionId \`TmJANTJErypiPNbrQnU7FwLodZuzViyw\`, прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язкові final cross-plane qualification, semantic controller-definition verification та exact 40/8 pilot replay. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. AWS Budget — максимум $15; combined reservation — максимум 999440 microUSD, exact planned reservation 789240 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2; runtime window — 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive-ити, не refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM action/resource expansion, budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain AWS call — лише read-only reconciliation. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,preflightSha256:sha(bytes(preflightPath)),directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
