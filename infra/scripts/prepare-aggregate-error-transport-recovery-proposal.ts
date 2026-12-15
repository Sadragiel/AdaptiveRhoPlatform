/** Immutable proposal for bounded Node 22 AggregateError exact-read repair and one new E2E. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261119220000',targetCampaign='v2-adaptive-e2e-20261120010000';
const approvalId='RESEARCH-FAST-PATH-AGGREGATE-ERROR-EXACT-READ-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const packetPath='artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-qualified-packet-v2.json';
const validatorPath='artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-validator-image/manifest.json';
const materializationDir='artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-materialization';
const preflightPath='artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-preflight.json';
const terminalPath='artifacts/research-fast-path/20261009-simplified-path/qualified-e2e-v2-adaptive-e2e-20261119220000/terminal-diagnostic.json';
const packagePath='artifacts/step14b/adaptive-host-package-2f3f2945223549049fc37199f01213ba/package.json';
const verificationPath='artifacts/step14b/adaptive-host-package-2f3f2945223549049fc37199f01213ba/verification-1795121577390/verification.json';
const replayBundlePath='artifacts/step14b/adaptive-host-package-2f3f2945223549049fc37199f01213ba/pilot-replay.cjs';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-cb37a8c597a7410f/fixture.json';
const policyDir='artifacts/research-fast-path/aggregate-error-transport-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-2f3f2945',imageDigest='sha256:1a2e488ca8db73e75d55a566478dbeb02375201b0288f3dec9c297abc1a10b0c';
const bytes=(path:string)=>readFileSync(resolve(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8'));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3');assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);
const pkg=json(packagePath),installed=qualifiedAdaptiveHostEvidence(packet);assert.deepEqual(installed,{hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json']});
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');assert.equal(validator.imageDigest,packet.context.runtime.validatorImage.digest);
const materialization=json(`${materializationDir}/manifest.json`),binding=json(`${materializationDir}/binding-qualification.json`),preflight=json(preflightPath),terminal=json(terminalPath),verification=json(verificationPath);
assert.equal(materialization.status,'PASS');assert.equal(materialization.targetCampaign,targetCampaign);assert.equal(binding.status,'PASS');assert.equal(preflight.status,'PASS');
assert.equal(preflight.ledger.reservedMicroUsd,22_887_960);assert.equal(preflight.ledger.capMicroUsd,24_000_000);assert.equal(preflight.ledger.minimumRequiredCapMicroUsd,23_844_200);assert.equal(preflight.ledger.remainingAfterProspectiveMicroUsd,155_800);
assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.result,'TERMINAL_FAILED_NOT_REDRIVABLE');assert.equal(terminal.adaptiveLaunch.failureMarker,'LAUNCH_CAPSULE_OTHER');assert.equal(terminal.adaptiveLaunch.phase,'LAUNCH_EVIDENCE');assert.equal(terminal.adaptiveLaunch.admissionStarted,false);assert.equal(terminal.adaptiveLaunch.controllerStarted,false);
assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);assert.equal(verification.failureRedaction.canonicalStdoutSideChannel,true);
const inspected=JSON.parse(execFileSync('docker',['image','inspect',image],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(inspected.Id,imageDigest);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
const replay=JSON.parse(execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1',
 '--mount',`type=bind,source=${join(root,replayBundlePath)},target=/qa/pilot-replay.cjs,readonly`,'--mount',`type=bind,source=${join(root,fixturePath)},target=/qa/fixture.json,readonly`,
 '--entrypoint','/usr/local/bin/node',image,'/qa/pilot-replay.cjs','/qa/fixture.json'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8e6}));
assert.equal(replay.status,'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION');assert.equal(replay.awsCalls,0);assert.equal(replay.datasetSplit,'test');
const replayHash=save('network-disabled-exact-40x8-replay.json',replay);

const diagnostic={schemaVersion:'research-fast-path.aggregate-error-exact-read-repair-diagnostic.1',failedCampaign,targetCampaign,
 observed:{terminalEvidenceSha256:sha(bytes(terminalPath)),failurePhase:'LAUNCH_EVIDENCE',failureMarker:'LAUNCH_CAPSULE_OTHER',rawProductionExceptionMasked:true,
  generationEvaluationTrainingSelectionCompleted:true,adaptiveAdmissionStarted:false,adaptiveControllerStarted:false,safeClosure:terminal.safeClosure},
 deterministicEvidence:{exactCapsuleAndHeadReadback:'PASS',exactHostEvidence:'PASS',exact40x8Replay:'PASS',campaignBoundIamAndBindings:'PASS'},
 supportedInference:{claimStrength:'INFERENCE_NOT_RAW_EXCEPTION_PROOF',runtime:'Node 22',deployedGap:'classifier traversed cause/originalError but not AggregateError.errors[]',
  failureClass:'a transient DNS/socket/service error nested in Node 22 AggregateError.errors[] could be reduced to OTHER and skip the one approved second exact-version read'},
 repair:{operation:'s3:GetObjectVersion exact VersionId only',sdkMaxAttempts:1,applicationAttemptsMaximum:2,retryDelayMilliseconds:100,
  traversal:{cause:true,originalError:true,aggregateErrorsMaximumPerNode:4,maximumDepthExclusive:5,maximumNodes:16,cycleSafe:true},
  precedence:['AUTH','METADATA','TRANSIENT','OTHER'],mutationRetries:false,rawChildOutputForwarded:false},
 analogAudit:{adaptiveExactReadersUsingClassifier:['launch capsule and launch evidence exact-version reads'],scientificFinalizerTransport:'separate implementation unchanged',validatorTransport:'separate implementation unchanged',mutationClientsChanged:false},
 qualification:{typescriptBuild:'PASS',fullInfrastructureTests:'2379/2379 PASS',pythonBridgeTests:'74/74 PASS',cdkSynth:'PASS',hardenedSinglePlatformAdaptiveHost:'PASS',
  networkDisabledExact40x8Replay:{status:replay.status,evidenceSha256:replayHash,fixtureHash:replay.fixtureHash,preparationHash:replay.preparationHash,lineageHash:replay.lineageHash},
  canonicalMaterialization:'PASS',freshReadOnlyPreflight:'PASS'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes),preflightHash=sha(bytes(preflightPath));
const policyNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const sourcePaths=['infra/lib/adaptive-versioned-objects.ts','infra/lib/adaptive-launch-host.ts','infra/bin/adaptive-host.ts','infra/test/adaptive-versioned-objects.test.ts',
 'infra/scripts/capture-aggregate-error-transport-recovery-preflight.ts','infra/scripts/prepare-aggregate-error-transport-recovery-proposal.ts','infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts','infra/scripts/verify-pilot-lineage-container.ts',
 'python/adaptive_rho/adaptive_host_ric.py','python/tests/test_adaptive_host_ric.py','containers/Dockerfile.adaptive-host',terminalPath,preflightPath,packetPath,validatorPath,
 `${materializationDir}/manifest.json`,`${materializationDir}/binding-qualification.json`,packagePath,verificationPath,replayBundlePath,fixturePath,
 `${policyDir}/manifest.json`,...policyNames.map(name=>`${policyDir}/${name}.before.redacted.json`)];
const files=sourcePaths.map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};}).sort((a,b)=>a.path.localeCompare(b.path));
const sourceInventoryHash=save('source-inventory.json',{schemaVersion:'research-fast-path.aggregate-error-exact-read-repair-inventory.1',files});
const proposal={schemaVersion:'research-fast-path.aggregate-error-exact-read-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacketHash,preflightHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash,schemaVersion:packet.schemaVersion,targetHostEvidence:installed},
 ledger:{writesRequired:0,reservedMicroUsd:22_887_960,capMicroUsd:24_000_000,prospectiveParentPlusChildMicroUsd:956_240,remainingAfterProspectiveMicroUsd:155_800,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-aggregate-error-transport-repair-20261119',publicationMaximum:1,mediaType:'application/vnd.oci.image.manifest.v1+json'},
 campaignValidatorImage:{path:validatorPath,localImage:validator.localTag,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 transportRepair:diagnostic.repair,
 e2e:{packetSha256:qualifiedPacketHash,settingsPutMaximum:7,scientificLaunchPlanPutMaximum:1,launchCapsulePutMaximum:1,managedPolicyWritesMaximum:8,
  stagedDeploymentsMaximum:8,templatePutMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingMutationsMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1,
  combinedReservationMaximumMicroUsd:999_440,adaptiveChildMaximumMicroUsd:167_000,workersMaximum:2,runtimeWindowSeconds:3600,leadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64,automaticMutationRetries:false},
 finalizerZip:{digest:'sha256:2acb10f4d7ae011331b831fd8bdd7b524c50fc53692b1aae7a9213230182b04c',versionId:'TmJANTJErypiPNbrQnU7FwLodZuzViyw',publication:'EXACT_NO_WRITE_ADOPTION'},
 historicalCampaign:{campaign:failedCampaign,redrive:false,refund:false,reregister:false,restart:false},requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.aggregate-error-exact-read-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,sourceInventoryHash,
 diagnosticEvidenceHash,preflightHash,targetCampaign,configurationHash:packet.context.configurationHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю terminal failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive launch зупинився у \`LAUNCH_EVIDENCE\` з marker \`LAUNCH_CAPSULE_OTHER\` до adaptive admission/controller start. Raw production exception була навмисно замаскована, тому точна причина є supported inference, а не raw-exception proof: deployed Node 22 classifier обходив \`cause/originalError\`, але не bounded \`AggregateError.errors[]\`, де могла бути вкладена transient DNS/socket/service помилка.\n\nПриймаю вузький repair: лише idempotent exact-version \`s3:GetObjectVersion\` обходить bounded cycle-safe \`cause\`, \`originalError\` і максимум чотири \`errors[]\` на вузол, depth < 5 і максимум 16 nodes. AUTH і METADATA мають пріоритет над TRANSIENT. SDK \`maxAttempts=1\`; максимум дві application attempts із delay 100 ms лише для transient exact-version read. Mutation retries, IAM actions/resources, budget і concurrency не розширювати.\n\nПриймаю build, 2379/2379 infrastructure tests, 74/74 Python bridge tests, CDK synth, hardened single-platform adaptive-host verification, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Ledger update не потрібен: reserved 22887960, cap 24000000; parent + child потребують 956240 і залишають 155800 microUSD. AWS Budget залишається максимум $15.\n\nПісля fresh read-only preflight дозволяю одним durable запуском опублікувати максимум два immutable single-platform images: repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\`; потім виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох existing campaign-scoped managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного conditional template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити ledger headroom, exact image digests/host evidence, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation максимум 999440 microUSD; adaptive child максимум 167000; workers максимум 2; runtime window 3600 секунд із lead 1200, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive/refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain call — лише read-only reconciliation. Зупинитися лише при потребі мого прямого втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-request.txt'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,preflightHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
