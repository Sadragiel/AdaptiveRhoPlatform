/** Immutable proposal for nested exact-read transport masking repair, 24M ledger renewal and one new E2E. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261119190000',targetCampaign='v2-adaptive-e2e-20261119220000';
const approvalId='RESEARCH-FAST-PATH-NESTED-TRANSPORT-MASKING-AND-LEDGER-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const packetPath='artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-qualified-packet.json';
const validatorPath='artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-validator-image/manifest.json';
const materializationDir='artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-materialization-v2';
const materializationPath=`${materializationDir}/manifest.json`,bindingPath=`${materializationDir}/binding-qualification.json`;
const preflightPath='artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-preflight.json';
const capsulePath='artifacts/research-fast-path/adaptive-launch-v2-adaptive-e2e-20261119190000-capsule.json';
const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261119T150908Z/status-15d0c514-a8e4-4756-b214-7b0bb47f9c44.json';
const packagePath='artifacts/step14b/adaptive-host-package-a353aadac53a4ce8bc7bc4affdcd4ae9/package.json';
const verificationPath='artifacts/step14b/adaptive-host-package-a353aadac53a4ce8bc7bc4affdcd4ae9/verification-1795104181132/verification.json';
const replayBundlePath='artifacts/step14b/adaptive-host-package-a353aadac53a4ce8bc7bc4affdcd4ae9/pilot-replay.cjs';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-cb37a8c597a7410f/fixture.json';
const policyDir='artifacts/research-fast-path/nested-transport-masking-ledger-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-a353aada',imageDigest='sha256:5677021e98c200e53665ea3b7125e6bd1fb98390c454f648a03ca00a370b6ac7';
const bytes=(path:string)=>readFileSync(resolve(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8'));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3');assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);
const pkg=json(packagePath),installed=qualifiedAdaptiveHostEvidence(packet);assert.deepEqual(installed,{hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json']});
assert.match(bytes(packagePath.replace('package.json','host.cjs')).toString('utf8'),/MAX_MONTHLY_EXECUTION_CAP_MICRO_USD = 24e6/);
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');assert.equal(validator.imageDigest,packet.context.runtime.validatorImage.digest);
const materialization=json(materializationPath),binding=json(bindingPath),preflight=json(preflightPath),terminal=json(terminalPath),verification=json(verificationPath);
assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);assert.equal(binding.status,'PASS');assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');
assert.equal(preflight.ledger.reservedMicroUsd,22_098_720);assert.equal(preflight.ledger.capMicroUsd,23_000_000);assert.equal(preflight.ledger.minimumRequiredCapMicroUsd,23_054_960);
assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');assert.deepEqual(terminal.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);
assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);assert.equal(verification.failureRedaction.canonicalStdoutSideChannel,true);

const diagnostic={schemaVersion:'research-fast-path.nested-transport-masking-ledger-repair-diagnostic.1',failedCampaign,targetCampaign,
 evidence:{terminal:sha(bytes(terminalPath)),capsule:sha(bytes(capsulePath)),preflight:sha(bytes(preflightPath)),package:sha(bytes(packagePath)),verification:sha(bytes(verificationPath)),fixture:sha(bytes(fixturePath)),replayBundle:sha(bytes(replayBundlePath))},
 findings:{terminalStages:['generation','evaluation','training','selection'],failurePhase:'LAUNCH_EVIDENCE',adaptiveAdmissionCreated:false,adaptiveControllerStarted:false,
  exactCapsuleReplay:'PASS',exact40x8Replay:'PASS',liveIamSimulation:'PASS',exactAdmissionTransactionReplay:'PASS',productionRawExceptionMasked:true,
  boundedConclusion:'all deterministic evidence and admission boundaries pass; remaining production-only exact-version S3 failures can be wrapped in bounded Smithy cause/originalError chains and prior stderr-only phase transport can be masked by warnings'},
 repair:{exactVersionReadAttemptsMaximum:2,retryDelayMilliseconds:100,sdkMaxAttempts:1,transientExactVersionReadOnly:true,boundedCauseDepth:5,cycleSafe:true,
  classificationPrecedence:['AUTH','METADATA','TRANSIENT','OTHER'],canonicalFailureEnvelope:true,rawChildOutputForwarded:false,mutationRetries:false,
  cumulativeLedgerCapMicroUsd:24_000_000,awsBudgetUsd:15,perCampaignBoundsExpanded:false,iamExpanded:false},
 qualification:{typescriptBuild:'PASS',fullInfrastructureTests:'2378/2378 PASS',pythonBridgeTests:'74/74 PASS',cdkSynth:'PASS',hardenedSinglePlatformAdaptiveHost:'PASS',
  networkDisabledExact40x8Replay:{status:'PASS',fixtureHash:'sha256:cb37a8c597a7410ff5122f2c967f8f3156614a6d7b4a8c07f79244a28213d191',preparationHash:'sha256:386c4ad5cd2fcc4b339dcc1abbd0c3b484d51bc3958d70e3e66fb9aa88d659ef',lineageHash:'sha256:51a05f7f7f9a4712b09aa9fdb77209fe73b7727390b47fbe92d6988760fd3581'},
  canonicalMaterialization:'PASS',freshReadOnlyPreflight:'PASS_EXCEPT_CONDITIONAL_LEDGER_HEADROOM'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes),preflightHash=sha(bytes(preflightPath));
const policyNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const sourcePaths=['infra/lib/adaptive-versioned-objects.ts','infra/lib/adaptive-launch-host.ts','infra/bin/adaptive-host.ts','python/adaptive_rho/adaptive_host_ric.py','infra/lib/execution-envelope.ts','infra/lib/research-fast-path-qualified-packet.ts',
 'infra/test/adaptive-versioned-objects.test.ts','infra/test/adaptive-launch-host.test.ts','infra/test/execution-envelope.test.ts','python/tests/test_adaptive_host_ric.py','python/scripts/verify_adaptive_host_failure_code.py',
 'infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts','infra/scripts/verify-pilot-lineage-container.ts','infra/scripts/capture-nested-transport-masking-ledger-recovery-preflight.ts',
 'infra/scripts/prepare-nested-transport-masking-ledger-recovery-proposal.ts','containers/Dockerfile.adaptive-host',terminalPath,preflightPath,capsulePath,packetPath,validatorPath,materializationPath,bindingPath,packagePath,verificationPath,replayBundlePath,fixturePath,
 ...policyNames.map(name=>`${policyDir}/${name}.before.redacted.json`)];
const files=sourcePaths.map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};}).sort((a,b)=>a.path.localeCompare(b.path));
const sourceInventoryHash=save('source-inventory.json',{schemaVersion:'research-fast-path.nested-transport-masking-ledger-repair-inventory.1',files});
const proposal={schemaVersion:'research-fast-path.nested-transport-masking-ledger-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacketHash,preflightHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash,schemaVersion:packet.schemaVersion,targetHostEvidence:installed},
 ledgerRenewal:{fromMicroUsd:23_000_000,toMicroUsd:24_000_000,requiredReservedMicroUsd:22_098_720,condition:'reserved_micro_usd = 22098720 AND cap_micro_usd = 23000000',update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-nested-transport-masking-repair-20261119',publicationMaximum:1,mediaType:'application/vnd.oci.image.manifest.v1+json'},
 campaignValidatorImage:{path:validatorPath,localImage:validator.localTag,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 transportRepair:{exactVersionS3GetObjectVersionOnly:true,sdkMaxAttempts:1,applicationAttemptsMaximum:2,delayMilliseconds:100,boundedCauseDepth:5,canonicalFailureEnvelope:true,mutationRetries:false},
 e2e:{packetSha256:qualifiedPacketHash,settingsPutMaximum:7,scientificLaunchPlanPutMaximum:1,launchCapsulePutMaximum:1,managedPolicyWritesMaximum:8,
  stagedDeploymentsMaximum:8,templatePutMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingMutationsMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1,
  combinedReservationMaximumMicroUsd:999_440,adaptiveChildMaximumMicroUsd:167_000,workersMaximum:2,runtimeWindowSeconds:3600,leadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64,automaticMutationRetries:false},
 finalizerZip:{digest:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw',publication:'EXACT_NO_WRITE_ADOPTION'},
 historicalCampaign:{campaign:failedCampaign,redrive:false,refund:false,reregister:false,restart:false},requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.nested-transport-masking-ledger-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,sourceInventoryHash,
 diagnosticEvidenceHash,preflightHash,targetCampaign,configurationHash:packet.context.configurationHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю terminal failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive launch зупинився у LAUNCH_EVIDENCE до adaptive admission/controller start. Exact capsule, 287 version-pinned 40/8 artifacts, host evidence, IAM simulations і exact admission transaction локально проходять; raw production exception була замаскована. Failed campaign не redrive/refund/re-register/restart.\n\nПриймаю repair: exact-version S3 classifier перевіряє bounded cycle-safe cause/originalError chain із пріоритетом AUTH і METADATA над TRANSIENT; SDK maxAttempts=1; максимум дві application attempts лише для transient idempotent s3:GetObjectVersion; delay 100 ms. Node/Python bridge передає лише canonical allowlisted failure code та не розкриває raw stdout/stderr. Mutation retries заборонені.\n\nПриймаю MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=24000000, build, 2378/2378 tests, Python bridge 74/74, CDK synth, hardened single-platform image, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Ledger: reserved 22098720, cap 23000000; parent + adaptive child потребують 956240; minimum cap 23054960.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd 23000000 → 24000000, лише якщо reserved_micro_usd = 22098720 і cap_micro_usd = 23000000. Reserved value не змінювати. AWS Budget залишається максимум $15.\n\nПісля exact ledger readback і повторного preflight дозволяю одним durable запуском опублікувати максимум два immutable single-platform images: repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\`; потім виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох existing managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити ledger headroom, exact image digests, target host evidence, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation максимум 999440 microUSD; adaptive child максимум 167000; workers максимум 2; runtime window 3600 секунд із lead 1200, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nБез additional campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain call — лише read-only reconciliation. Зупинитися лише при потребі мого прямого втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-request.txt'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,preflightHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
