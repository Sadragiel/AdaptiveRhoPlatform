/** Immutable proposal for one bounded exact-version read repair and a new E2E.
 * Consumes only completed local/read-only evidence and performs no AWS call. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261118230000',targetCampaign='v2-adaptive-e2e-20261119010000';
const approvalId='RESEARCH-FAST-PATH-ADAPTIVE-LAUNCH-EXACT-READ-TRANSPORT-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-proposal-v2');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const bytes=(path:string)=>readFileSync(join(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex'),
 save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261118T210752Z/status-77d0d192-9360-437e-b0e9-cbbcabc27855.json';
const productionDiagnosticPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-production-diagnostic.json';
const localTransactionPath='artifacts/research-fast-path/adaptive-admission-multikey-20261118230000-local-transaction.json';
const iamPath='artifacts/research-fast-path/20261009-simplified-path/qualified-e2e-v2-adaptive-e2e-20261118230000/adaptive-launch/iam-post-deploy-evidence.json';
const pilotDiagnosticPath='artifacts/step14b/pilot-lineage-runtime-6a4a2ed08fd934a0/diagnostic.redacted.json';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-6a4a2ed08fd934a0/fixture.json';
const preflightPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-preflight.json';
const packagePath='artifacts/step14b/adaptive-host-package-d88a9659c2e14facbe33074fff0460dc/package.json';
const hostPath='artifacts/step14b/adaptive-host-package-d88a9659c2e14facbe33074fff0460dc/host.cjs';
const verificationPath='artifacts/step14b/adaptive-host-package-d88a9659c2e14facbe33074fff0460dc/verification-1795038357355/verification.json';
const replayBundlePath='artifacts/step14b/adaptive-host-package-d88a9659c2e14facbe33074fff0460dc/pilot-replay.cjs';
const validatorPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-materialization/binding-qualification.json';
const packetPath='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-qualified-packet.json';
const policyBaseline='artifacts/research-fast-path/adaptive-launch-read-transport-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-d88a9659',imageDigest='sha256:47d9810402e6ce553cb67de4aa4352b60d0d9bf50e8ed31a8272c4290b0751fa';

const terminal=json(terminalPath);assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');
assert.deepEqual(terminal.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);
const production=json(productionDiagnosticPath);assert.equal(production.campaign,failedCampaign);assert.equal(production.status,'FAILED');
assert.equal(production.launch.logBoundary.genericRuntimeFailures,1);assert.equal(production.launch.logBoundary.classifiedPhaseMarkers,0);
assert.equal(production.state.adaptiveCampaignPresent,false);assert.deepEqual(production.state.ecs,{RUNNING:0,PENDING:0});
const local=json(localTransactionPath);assert.equal(local.status,'PASS_EXACT_ADMISSION_TRANSACTION_DYNAMODB_LOCAL');assert.equal(local.awsWrites,0);assert.equal(local.adaptiveAdmissionCreated,true);
const iam=json(iamPath);assert.equal(iam.status,'PASS');assert.deepEqual(iam.positive,{'dynamodb:PutItem':'allowed','dynamodb:UpdateItem':'allowed'});
assert(Object.values(iam.negatives).every(x=>x==='implicitDeny'));assert.equal(iam.awsWrites,0);
const pilot=json(pilotDiagnosticPath);assert.equal(pilot.campaign,failedCampaign);assert.equal(pilot.generationContexts,40);assert.equal(pilot.selectionContexts,8);assert.equal(pilot.fixtureHash,sha(bytes(fixturePath)));
const preflight=json(preflightPath);assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');assert.equal(preflight.targetIdentity,'ABSENT');assert.equal(preflight.awsWrites,0);
assert.deepEqual(preflight.ledger,{reservedMicroUsd:18_152_520,capMicroUsd:19_000_000,headroomMicroUsd:847_480,parentReservationMicroUsd:789_240,
 adaptiveChildMaximumMicroUsd:167_000,prospectiveCombinedDebitMicroUsd:956_240,deficitMicroUsd:108_760,minimumRequiredCapMicroUsd:19_108_760,proposedCapMicroUsd:20_000_000});
const verification=json(verificationPath);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);assert.equal(verification.actual.externalNetwork,false);
const host=bytes(hostPath).toString('utf8');assert.match(host,/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 2e7;/);assert.match(host,/transientReadFailure/);assert.match(host,/ADAPTIVE_HOST_FAILED:/);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',image],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,imageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const replay=JSON.parse(execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1',
 '--mount',`type=bind,source=${join(root,replayBundlePath)},target=/qa/pilot-replay.cjs,readonly`,'--mount',`type=bind,source=${join(root,fixturePath)},target=/qa/fixture.json,readonly`,
 '--entrypoint','/usr/local/bin/node',image,'/qa/pilot-replay.cjs','/qa/fixture.json'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6}));
assert.equal(replay.status,'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION');assert.equal(replay.awsCalls,0);assert.equal(replay.datasetSplit,'test');const replayHash=save('network-disabled-exact-40x8-replay.json',replay);
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');
const materialization=json(materializationPath);assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);assert.equal(json(bindingPath).status,'PASS');
const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));assert.equal(packet.context.campaignId,targetCampaign);
assert.equal(packet.adaptive?.platformImageDigest,imageDigest);assert.equal(packet.context.runtime.validatorImage.digest,validator.imageDigest);

const diagnostic={schemaVersion:'research-fast-path.adaptive-launch-exact-read-transport-repair-diagnostic.1',failedCampaign,targetCampaign,
 evidence:{terminal:sha(bytes(terminalPath)),productionBoundary:sha(bytes(productionDiagnosticPath)),localTransaction:sha(bytes(localTransactionPath)),
  liveIamSimulation:sha(bytes(iamPath)),exact40x8:sha(bytes(pilotDiagnosticPath)),fixture:sha(bytes(fixturePath))},
 findings:{failureBoundary:'after exact generation/evaluation/training/selection and before adaptive admission/controller start',genericRuntimeFailure:true,
  classifiedPhaseMarkerAbsent:true,exact40x8Replay:'PASS',exactAdmissionTransactionDynamoDbLocal:'PASS',liveCampaignBoundIamSimulation:'PASS',
  deterministicBindingOrTransactionFailureReproduced:false,remainingSupportedAwsOnlyClass:'transient exact-version S3 transport/service failure before the former phase boundary',
  rootCauseCertainty:'SUPPORTED_INFERENCE_NOT_DIRECTLY_OBSERVED_BECAUSE_PRODUCTION_EXCEPTION_WAS_MASKED'},
 repair:{exactVersionGetOnly:true,initialAttemptPlusOneBoundedRetry:true,transientTransportOrServiceFailuresOnly:true,sdkMaxAttemptsRemainsOne:true,
  mutationRetries:false,allVersionOwnerPrefixSizeAndContentHashChecksPreserved:true,capsuleReadNowClassifiedAsLaunchEvidence:true,unknownAndSensitiveErrorsRemainRedacted:true,
  monthlyRuntimeCapMicroUsd:20_000_000,iamActionsOrResourcesExpanded:false,budgetOrConcurrencyExpanded:false},
 qualification:{typescriptBuild:'PASS',fullInfraTests:'2368/2368 PASS',cdkSynth:'PASS',hardenedSinglePlatformAdaptiveHost:'PASS',
  networkDisabledExact40x8ReplayHash:replayHash,canonicalMaterialization:'PASS',freshReadOnlySafetyGates:'PASS_EXCEPT_LEDGER_HEADROOM'},ledgerBlocker:preflight.ledger,awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes);
const policyFiles=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
 .map(name=>`${policyBaseline}/${name}.before.redacted.json`);
const sourcePaths=['infra/lib/adaptive-versioned-objects.ts','infra/lib/adaptive-launch-host.ts','infra/lib/execution-envelope.ts',
 'infra/test/adaptive-versioned-objects.test.ts','infra/test/adaptive-launch-host.test.ts','infra/test/execution-envelope.test.ts',
 'infra/scripts/diagnose-adaptive-admission-prewrite-readonly.ts','infra/scripts/capture-adaptive-launch-read-transport-diagnostic.ts',
 'infra/scripts/capture-adaptive-launch-read-transport-recovery-preflight.ts','infra/scripts/prepare-adaptive-launch-read-transport-recovery-proposal.ts',
 'infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts','infra/scripts/verify-pilot-lineage-container.ts',
 'python/scripts/verify_adaptive_host_container.py','containers/Dockerfile.adaptive-host',terminalPath,productionDiagnosticPath,localTransactionPath,iamPath,pilotDiagnosticPath,fixturePath,
 preflightPath,packagePath,hostPath,verificationPath,replayBundlePath,validatorPath,materializationPath,bindingPath,packetPath,...policyFiles];
const inventory={schemaVersion:'research-fast-path.adaptive-launch-exact-read-transport-recovery-inventory.1',files:sourcePaths.slice().sort().map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};})};
const sourceInventoryHash=save('source-inventory.json',inventory);
const proposal={schemaVersion:'research-fast-path.adaptive-launch-exact-read-transport-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash},
 conditionalLedgerRepair:{table:'adaptive-rho-dev-control-metadata',pk:'MONTH#2026-11',sk:'EXECUTION_RESERVATIONS',oldCapMicroUsd:19_000_000,newCapMicroUsd:20_000_000,
  requiredReservedMicroUsd:18_152_520,update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 adaptiveLaunchReadRepair:{service:'s3:GetObjectVersion',scope:'exact immutable version only',attemptsMaximum:2,automaticMutationRetries:false,sdkMaxAttempts:1,
  checksPreserved:['owner','bucket','campaign/configuration prefix','request/response VersionId','size','content hash'],phaseClassification:'bounded non-sensitive'},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-exact-read-transport-repair-20261119',publicationMaximum:1},
 campaignValidatorImage:{path:validatorPath,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 noWriteAdoptions:{finalizerZip:{sha256:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw'}},
 effects:{ledgerWritesMaximum:1,ecrPublicationsMaximum:2,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
  launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingInsertMaximum:1,
  operatorMutationsMaximum:4,parentWorkflowStarts:1},
 mandatoryGates:['conditional exact ledger cap repair followed by exact readback','fresh read-only preflight after ledger repair','exact image digest readback',
  'strict two-view review before every ExecuteChangeSet','exact target campaign transaction IAM readback and simulations','prospective parent plus adaptive-child ledger headroom',
  'final cross-plane qualification','exact 40/8 TEST lineage replay','shared rate ID and recomputed parentRegistrationIdentityHash',
  'exact adaptive controller workflow and qualified adaptive-launch ARN in parent workflow and invoke policy'],
 bounds:{awsBudgetUsd:15,monthlyInternalCapMicroUsd:20_000_000,combinedReservationMaximumMicroUsd:999_440,exactParentReservationMicroUsd:789_240,
  adaptiveChildMicroUsd:167_000,prospectiveCombinedDebitMicroUsd:956_240,maximumConcurrentWorkers:2,approvalValiditySeconds:604_800,runtimeWindowSeconds:3600,
  windowLeadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeEveryMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,completedMutationNeverRepeated:true,automaticMutationRetries:false},
 historicalCampaigns:{redrive:false,refund:false,reregister:false,restart:false},executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.adaptive-launch-exact-read-transport-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,
 sourceInventoryHash,diagnosticEvidenceHash,productionDiagnosticSha256:sha(bytes(productionDiagnosticPath)),localTransactionSha256:sha(bytes(localTransactionPath)),
 iamSimulationSha256:sha(bytes(iamPath)),preflightEvidenceSha256:sha(bytes(preflightPath)),adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,
 requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю діагностичний висновок для failed campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились; adaptive admission/controller start не відбулися. Exact 40/8 replay, production pre-write replay, exact DynamoDB Local transaction і live campaign-bound IAM simulations пройшли. Production exception була замаскована до bounded phase marker, тому залишковою supported AWS-only failure class є transient exact-version S3 transport/service failure; це обґрунтований висновок, а не безпосередньо спостережений raw exception.\n\nПриймаю repair: у adaptive launch дозволити максимум дві attempts лише для idempotent exact-version s3:GetObjectVersion — початковий виклик і один bounded retry виключно при transient transport/service failure. SDK maxAttempts залишається 1. DynamoDB, Step Functions, ECS, CloudFormation, IAM, routing, funding, registration і workflow start не отримують automatic retries. Exact owner, bucket, campaign/configuration prefix, request/response VersionId, size і content-hash checks залишити fail-closed. Capsule read включити до bounded non-sensitive phase classification.\n\nПриймаю MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=20000000, full build/test 2368/2368, CDK synth, hardened single-platform adaptive-host verification, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Єдиний blocker — November internal ledger: reserved 18152520, cap 19000000; для нового parent + adaptive child потрібно 956240, minimum cap 19108760.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd з 19000000 на 20000000, лише якщо reserved_micro_usd = 18152520 і cap_micro_usd = 19000000. Reserved value не змінювати. AWS Budget залишається максимум $15.\n\nПісля exact ledger readback і повторного fresh preflight дозволяю одним durable запуском опублікувати максимум два immutable images — repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\` — та виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох наявних campaign-scoped managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити ledger headroom, exact target-campaign adaptive-launch IAM readback/simulations, image digests, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2; runtime window — 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive-ити, не refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM action/resource expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain AWS call — лише read-only reconciliation. Зупинитися лише при потребі мого безпосереднього втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-prompt.md'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,
 productionDiagnosticSha256:sha(bytes(productionDiagnosticPath)),preflightEvidenceSha256:sha(bytes(preflightPath)),adaptiveHostImageDigest:imageDigest,
 validatorImageDigest:validator.imageDigest,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
