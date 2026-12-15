/** Local-only immutable recovery proposal for the adaptive-launch object
 * transport budget defect found by the 20261117210000 technical E2E. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..');
const failedCampaign='v2-adaptive-e2e-20261117210000';
const targetCampaign='v2-adaptive-e2e-20261118010000';
const approvalId='RESEARCH-FAST-PATH-ADAPTIVE-LAUNCH-OBJECT-BUDGET-REPAIR-AND-E2E-20261118-V2';
const out=join(root,'artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-proposal-v2');
assert(!existsSync(out),'immutable output already exists');mkdirSync(out,{recursive:true});
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const bytes=(path:string)=>readFileSync(join(root,path));
const json=(path:string)=>JSON.parse(bytes(path).toString('utf8'));
const save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};
const bundle=(image:string)=>execFileSync('docker',['run','--rm','--network','none','--entrypoint','/usr/local/bin/node',image,'-e',
  "process.stdout.write(require('fs').readFileSync('/app/host.cjs','utf8'))"],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6});

const oldImage='adaptive-rho-adaptive-host:local-e5bc5067',newImage='adaptive-rho-adaptive-host:local-36485478';
const oldBundle=bundle(oldImage),newBundle=bundle(newImage);
assert(oldBundle.includes('{ calls: 800, bytes: 128 * 1048576, objectBytes: 20 * 1048576, writes: 1 }'));
assert(newBundle.includes('adaptiveLaunchObjectLimits = Object.freeze({ calls: 800, bytes: 64 * 1048576, objectBytes: 20 * 1048576, writes: 1 })'));
const oldBundleSha256=sha(oldBundle),newBundleSha256=sha(newBundle);
assert.equal(oldBundleSha256,'sha256:a48f6d5ff872c461bdfbe9faea07f9fe86c357a673985233ffec19debc7c421d');
assert.equal(newBundleSha256,'sha256:c1b72d1bbe4c959090bfcd8d7a2dfe4db57ff8c685655b818af8ffc59b210e1e');

const statusPath='artifacts/step14b/research-fast-path-step5-continuation-20261117T215859Z/status-9e9a9e4b-e48f-44e7-9f6a-2da20ae4aa3b.json';
const status=json(statusPath);assert.equal(status.campaign,failedCampaign);assert.equal(status.status,'FAILED');
assert.deepEqual(status.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);
assert(status.attempts.every((x:any)=>x.stopped===true));
const verificationPath='artifacts/step14b/adaptive-host-package-36485478b3c3478c9896fe9de7b020eb/verification-1794954909546/verification.json';
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');
assert.equal(verification.imageId,'sha256:e85ca43fd97664d5cca354642e6d66bb3a3e6fdf30e3d866163e0d237fc37352');
const validatorManifestPath='artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-validator-image-v3/manifest.json';
const validator=json(validatorManifestPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');
assert.equal(validator.imageDigest,'sha256:1af487f5befeca7665ca91bc4fe02805495f0a064776c06ee64c028970a7327d');
const packetPath='artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-qualified-packet-v3.json';
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.context.runtime.validatorImage.digest,validator.imageDigest);
assert.equal(packet.adaptive?.platformImageDigest,verification.imageId,'qualified packet must bind repaired adaptive-host image');
const materializationPath='artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-materialization-v2/manifest.json';
const materialization=json(materializationPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);
const preflightPath='artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-preflight-v2.json';
const preflight=json(preflightPath);assert.equal(preflight.status,'PASS');assert.equal(preflight.campaign,targetCampaign);assert.equal(preflight.awsWrites,0);

const diagnostic={schemaVersion:'research-fast-path.adaptive-launch-object-budget-diagnostic.1',failedCampaign,targetCampaign,
  observed:{terminalStatus:status.status,completedScientificStages:status.attempts.map((x:any)=>x.stage),allObservedTasksStopped:true,
    adaptiveControllerStarted:false,adaptiveAdmissionRowsCreated:false},
  rootCause:{component:'adaptive-launch host',oldBundleSha256,configuredAggregateReadBytes:128*1048576,
    transportMaximumAggregateReadBytes:64*1048576,failurePoint:'AdaptiveVersionedObjects constructor before evidence/admission/controller start',
    classification:'deterministic local configuration contradiction'},
  repair:{newBundleSha256,configuredAggregateReadBytes:64*1048576,calls:800,maximumObjectBytes:20*1048576,writes:1,
    preservesOwnerVersionSizeHashAndPrefixChecks:true},
  qualification:{targetedRegression:'PASS',typescriptBuild:'PASS',infraTests:'2350/2350 PASS',cdkSynth:'PASS',
    adaptiveHostNetworkDisabledContainer:'PASS',campaignValidatorNetworkDisabledReplay:'PASS',freshAwsPreflight:'PASS'},
  awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic);
const sourcePaths=[
  'infra/lib/adaptive-launch-host.ts','infra/lib/adaptive-versioned-objects.ts','infra/test/adaptive-launch-host.test.ts',
  'infra/lib/research-fast-path-qualified-packet.ts','infra/test/research-fast-path-qualified-packet.test.ts',
  'infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts',
  'infra/scripts/prepare-research-fast-path-qualified-packet.ts','infra/scripts/prepare-research-fast-path-validator-runtime-image.ts','infra/scripts/capture-research-fast-path-final-preflight.ts',
  'infra/scripts/prepare-adaptive-launch-object-budget-recovery.ts','containers/Dockerfile.adaptive-host',
  statusPath,verificationPath,validatorManifestPath,materializationPath,
  'artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-materialization-v2/binding-qualification.json',
  'artifacts/research-fast-path/adaptive-launch-object-budget-repair-20261118-live-policy-baseline/manifest.json',
  packetPath,preflightPath,
];
const inventory={schemaVersion:'research-fast-path.adaptive-launch-object-budget-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory),qualifiedPacketHash=sha(packetBytes);
const proposal={schemaVersion:'research-fast-path.adaptive-launch-object-budget-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,
  failedCampaign,targetCampaign,configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,
  diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},
  repairedAdaptiveHostImage:{localImage:newImage,digest:verification.imageId,remoteTag:'step14b-adaptive-host-object-budget-repair-20261118',publicationMaximum:1},
  campaignValidatorImage:{path:validatorManifestPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
  noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
  effects:{ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
    launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,
    executeChangeSetMaximum:8,routingInsertMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1},
  mandatoryGates:['fresh read-only preflight before first write','publish and exact-readback repaired adaptive-host digest',
    'strict two-view review before every ExecuteChangeSet','exact campaign/configuration and actual S3 VersionId binding',
    'shared rate ID and recomputed parentRegistrationIdentityHash','exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
  bounds:{awsBudgetUsd:15,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000,maximumConcurrentWorkers:2,
    approvalValiditySeconds:604800,runtimeWindowSeconds:3600,windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
  durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
  historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.adaptive-launch-object-budget-recovery-manifest.1',approvalId,
  proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,adaptiveHostImageDigest:proposal.repairedAdaptiveHostImage.digest,
  validatorImageDigest:proposal.campaignValidatorImage.digest,preflightSha256:sha(bytes(preflightPath)),requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю доведену причину failure campaign \`${failedCampaign}\`: adaptive-launch створював bounded S3 transport з aggregate read budget 128 MiB, тоді як сам transport fail-closed дозволяє максимум 64 MiB, тому launch детерміновано падав до adaptive admission/controller start. Приймаю repaired bundle \`${newBundleSha256}\`, network-disabled adaptive-host qualification і full build/test (2350/2350)/CDK synth.\n\nДозволяю одним durable запуском виконати exact adaptive-launch object-budget repair і рівно один technical E2E для нової campaign \`${targetCampaign}\` у точних межах proposal. Failed campaign \`${failedCampaign}\` не redrive-ити, не перефінансовувати, не перереєстровувати й не запускати повторно.\n\nПісля fresh read-only preflight дозволяю максимум дві immutable ECR publications: repaired adaptive-host image \`${proposal.repairedAdaptiveHostImage.digest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` та campaign-bound validator image \`${proposal.campaignValidatorImage.digest}\` з tag \`${proposal.campaignValidatorImage.remoteTag}\`. Дозволяю максимум 8 writes для чотирьох наявних managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 immutable launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet та одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption digest \`sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c\`, VersionId \`TmJANTJErypiPNbrQnU7FwLodZuzViyw\`; повторно не публікувати.\n\nAdaptive-core і adaptive-launch deployments мають використовувати exact repaired adaptive-host digest, а qualified packet має криптографічно містити цей digest замість historical source-capsule digest. Перед routing і paid mutations обов'язково виконати final v2 cross-plane qualification: exact campaign/configuration, actual S3 VersionId, shared rate ID, recomputed parentRegistrationIdentityHash, exact adaptive controller workflow ARN, exact qualified adaptive-launch ARN одночасно у parent workflow та invoke policy. Placeholder, historical або mixed binding відхиляти fail-closed.\n\nПісля PASS дозволяю один conditional routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud-side monitoring і version-pinned verification усіх шести stages. AWS Budget — максимум $15; combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000 microUSD; simultaneous workers — максимум 2. Approval validity — 604800 секунд; runtime window — рівно 3600 секунд, materialized just-in-time з lead 1200 секунд, мінімум 3000 секунд перед першою paid mutation і рівно 64 watchdog calls.\n\nПеред кожною mutation зберігати durable intent. Після відключення світла або uncertain AWS call — лише read-only reconciliation; завершені mutations не повторювати. Без додаткових campaigns, automatic mutation retries, ручних Lambda invocations, розширення IAM actions/resources, збільшення budget/concurrency або повторного workflow start. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E result verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,
  diagnosticEvidenceHash,adaptiveHostImageDigest:proposal.repairedAdaptiveHostImage.digest,validatorImageDigest:proposal.campaignValidatorImage.digest,
  preflightSha256:sha(bytes(preflightPath)),directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
