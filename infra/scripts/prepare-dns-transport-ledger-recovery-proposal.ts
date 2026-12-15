/** Immutable local proposal for DNS/HTTP2 exact-read transport repair and ledger renewal. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..'),failedCampaign='v2-adaptive-e2e-20261119160000',targetCampaign='v2-adaptive-e2e-20261119190000';
const approvalId='RESEARCH-FAST-PATH-DNS-TRANSPORT-AND-LEDGER-REPAIR-AND-E2E-20261119';
const out=join(root,'artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-proposal');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const packetPath='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-qualified-packet.json';
const validatorPath='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-validator-image/manifest.json';
const materializationPath='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-materialization/manifest.json';
const bindingPath='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-materialization/binding-qualification.json';
const preflightPath='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-preflight.json';
const capsulePath='artifacts/research-fast-path/dns-transport-ledger-recovery-source-20261119160000.json';
const terminalPath='artifacts/step14b/research-fast-path-step5-continuation-20261119T133510Z/status-0ce17397-f95c-4387-96e4-842c3badcd83.json';
const packagePath='artifacts/step14b/adaptive-host-package-bf2b1afdf2af4f18b6a866ef4c867e1f/package.json';
const verificationPath='artifacts/step14b/adaptive-host-package-bf2b1afdf2af4f18b6a866ef4c867e1f/verification-1795097067552/verification.json';
const fixturePath='artifacts/step14b/pilot-lineage-runtime-6a4a2ed08fd934a0/fixture.json';
const policyDir='artifacts/research-fast-path/dns-transport-ledger-recovery-20261119-live-policy-baseline';
const image='adaptive-rho-adaptive-host:local-bf2b1afe',imageDigest='sha256:bc5812d177abff747aa703e7fbc9006bcc26514df914665842f749da26b3914c';
const bytes=(path:string)=>readFileSync(resolve(root,path)),json=(path:string)=>JSON.parse(bytes(path).toString('utf8'));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const save=(name:string,value:unknown)=>{const body=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),body,{flag:'wx'});return sha(body);};

const packetBytes=bytes(packetPath),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3');assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.adaptive?.platformImageDigest,imageDigest);
const pkg=json(packagePath),installed=qualifiedAdaptiveHostEvidence(packet);assert.deepEqual(installed,{hostCodeHash:pkg.hashes['host.cjs'],hostRuntimeManifestHash:pkg.hashes['host-runtime.json']});
const validator=json(validatorPath);assert.equal(validator.campaign,targetCampaign);assert.equal(validator.networkDisabledReplay,'PASS');assert.equal(validator.imageDigest,packet.context.runtime.validatorImage.digest);
const materialization=json(materializationPath),binding=json(bindingPath),preflight=json(preflightPath),terminal=json(terminalPath),verification=json(verificationPath);
assert.equal(materialization.status,'PASS');assert.equal(binding.status,'PASS');assert.equal(preflight.status,'BLOCKED_LEDGER_HEADROOM');assert.equal(preflight.otherSafetyGates,'PASS');
assert.equal(preflight.ledger.reservedMicroUsd,21_309_480);assert.equal(preflight.ledger.capMicroUsd,22_000_000);assert.equal(preflight.ledger.minimumRequiredCapMicroUsd,22_265_720);
assert.equal(terminal.campaign,failedCampaign);assert.equal(terminal.status,'FAILED');assert.deepEqual(terminal.attempts.map((x:any)=>x.stage),['generation','evaluation','training','selection']);assert.equal(verification.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(verification.imageId,imageDigest);

const diagnostic={schemaVersion:'research-fast-path.dns-transport-ledger-repair-diagnostic.1',failedCampaign,targetCampaign,
 evidence:{terminal:sha(bytes(terminalPath)),capsule:sha(bytes(capsulePath)),preflight:sha(bytes(preflightPath)),package:sha(bytes(packagePath)),verification:sha(bytes(verificationPath)),fixture:sha(bytes(fixturePath))},
 findings:{terminalStages:['generation','evaluation','training','selection'],failurePhase:'LAUNCH_EVIDENCE',adaptiveAdmissionCreated:false,adaptiveControllerStarted:false,
  observedAllowlistedMarker:'LAUNCH_CAPSULE_OTHER',liveIamSimulation:'PASS',exactCapsuleReplay:'PASS',productionRawExceptionMasked:true,
  boundedConclusion:'supported transient exact-version S3 DNS/HTTP2 transport errors were not classified before the repair',
  guaranteedNextRunBlockerWithoutLedgerRepair:'21309480 + 789240 + 167000 exceeds 22000000'},
 repair:{exactVersionReadAttemptsMaximum:2,retryDelayMilliseconds:100,sdkMaxAttempts:1,transientExactVersionReadOnly:true,
  addedTransientCodes:['ENOTFOUND','ERR_HTTP2_STREAM_ERROR:NGHTTP2_REFUSED_STREAM'],authStatuses:[401,403],metadataStatuses:[404,'NoSuchVersion'],mutationRetries:false,
  cumulativeLedgerCapMicroUsd:23_000_000,awsBudgetUsd:15,perCampaignBoundsExpanded:false,iamExpanded:false},
 qualification:{typescriptBuild:'PASS',fullInfrastructureTests:'2376/2376 PASS',cdkSynth:'PASS',hardenedSinglePlatformAdaptiveHost:'PASS',
  networkDisabledExact40x8Replay:{status:'PASS',fixtureHash:'sha256:6a4a2ed08fd934a022eea1b21484e6c7a21ca9c356d379ba0775196b8d54d501',preparationHash:'sha256:2ae04f3c96f98374b847a6bd2936ec8c32e307118291200c7cc7865b96e350c1',lineageHash:'sha256:07ae7c4379737c39c757c1a39c4d1ca9d64853183cac48b709b4d430b93d5830'},
  canonicalMaterialization:'PASS',freshReadOnlyPreflight:'PASS_EXCEPT_CONDITIONAL_LEDGER_HEADROOM'},awsWrites:0};
const diagnosticEvidenceHash=save('diagnostic-evidence.json',diagnostic),qualifiedPacketHash=sha(packetBytes),preflightHash=sha(bytes(preflightPath));
const policyNames=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const sourcePaths=['infra/lib/adaptive-versioned-objects.ts','infra/lib/execution-envelope.ts','infra/lib/research-fast-path-qualified-packet.ts',
 'infra/test/adaptive-versioned-objects.test.ts','infra/test/execution-envelope.test.ts','infra/scripts/capture-dns-transport-ledger-recovery-source.ts',
 'infra/scripts/capture-dns-transport-ledger-recovery-preflight.ts','infra/scripts/prepare-dns-transport-ledger-recovery-proposal.ts','infra/scripts/package-adaptive-host.ts',
 'infra/scripts/verify-adaptive-host-package.ts','infra/scripts/verify-pilot-lineage-container.ts','containers/Dockerfile.adaptive-host',terminalPath,preflightPath,capsulePath,
 packetPath,validatorPath,materializationPath,bindingPath,packagePath,verificationPath,fixturePath,
 ...policyNames.map(name=>`${policyDir}/${name}.before.redacted.json`)];
const files=sourcePaths.map(path=>{const body=bytes(path);return{path,sha256:sha(body),bytes:body.length};}).sort((a,b)=>a.path.localeCompare(b.path));
const sourceInventoryHash=save('source-inventory.json',{schemaVersion:'research-fast-path.dns-transport-ledger-repair-inventory.1',files});
const proposal={schemaVersion:'research-fast-path.dns-transport-ledger-repair-and-e2e.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId,failedCampaign,targetCampaign,
 diagnosticEvidenceHash,sourceInventoryHash,qualifiedPacketHash,preflightHash,qualifiedPacket:{path:packetPath,sha256:qualifiedPacketHash,schemaVersion:packet.schemaVersion,targetHostEvidence:installed},
 ledgerRenewal:{fromMicroUsd:22_000_000,toMicroUsd:23_000_000,requiredReservedMicroUsd:21_309_480,condition:'reserved_micro_usd = 21309480 AND cap_micro_usd = 22000000',update:'cap_micro_usd only',maximumWrites:1,reservedValueUnchanged:true,awsBudgetUsdUnchanged:15},
 repairedAdaptiveHostImage:{localImage:image,digest:imageDigest,remoteTag:'step14b-adaptive-host-dns-transport-repair-20261119',publicationMaximum:1,mediaType:'application/vnd.oci.image.manifest.v1+json'},
 campaignValidatorImage:{path:validatorPath,localImage:validator.localTag,digest:validator.imageDigest,remoteTag:validator.remoteTag,publicationMaximum:1},
 transportRepair:{exactVersionS3GetObjectVersionOnly:true,sdkMaxAttempts:1,applicationAttemptsMaximum:2,delayMilliseconds:100,mutationRetries:false},
 e2e:{packetSha256:qualifiedPacketHash,settingsPutMaximum:7,scientificLaunchPlanPutMaximum:1,launchCapsulePutMaximum:1,managedPolicyWritesMaximum:8,
  stagedDeploymentsMaximum:8,templatePutMaximum:8,createChangeSetMaximum:8,executeChangeSetMaximum:8,routingMutationsMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1,
  combinedReservationMaximumMicroUsd:999_440,adaptiveChildMaximumMicroUsd:167_000,workersMaximum:2,runtimeWindowSeconds:3600,leadSeconds:1200,minimumRemainingBeforePaidMutationSeconds:3000,watchdogCalls:64,automaticMutationRetries:false},
 finalizerZip:{publication:'EXACT_NO_WRITE_ADOPTION'},historicalCampaign:{campaign:failedCampaign,redrive:false,refund:false,reregister:false,restart:false},requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0};
const proposalHash=save('proposal.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.dns-transport-ledger-recovery-manifest.1',approvalId,proposalHash,qualifiedPacketHash,sourceInventoryHash,
 diagnosticEvidenceHash,preflightHash,targetCampaign,configurationHash:packet.context.configurationHash,adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, proposal \`${proposalHash}\`, qualified packet \`${qualifiedPacketHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidenceHash}\`.\n\nПриймаю terminal failure campaign \`${failedCampaign}\`: generation, evaluation, training і selection завершились, але adaptive launch зупинився у LAUNCH_EVIDENCE до adaptive admission/controller start. Exact capsule, IAM simulation, deterministic replay і 40/8 replay проходять; production raw exception була замаскована.\n\nПриймаю bounded repair: \`ENOTFOUND\` та exact Smithy \`ERR_HTTP2_STREAM_ERROR\` з \`NGHTTP2_REFUSED_STREAM\` є transient лише для idempotent exact-version \`s3:GetObjectVersion\`; SDK maxAttempts=1, максимум дві application attempts і delay 100 ms. HTTP 401/403 класифікуються AUTH, 404/NoSuchVersion — METADATA. Mutation retries заборонені.\n\nПриймаю MAX_MONTHLY_EXECUTION_CAP_MICRO_USD=23000000, build, 2376/2376 tests, CDK synth, hardened single-platform image, exact 40/8 network-disabled replay, canonical materialization і fresh read-only preflight. Ledger: reserved 21309480, cap 22000000; parent + adaptive child потребують 956240; minimum cap 22265720.\n\nПісля fresh read-only preflight дозволяю рівно один conditional DynamoDB UpdateItem для MONTH#2026-11 / EXECUTION_RESERVATIONS: змінити лише cap_micro_usd 22000000 → 23000000, лише якщо reserved_micro_usd = 21309480 і cap_micro_usd = 22000000. Reserved value не змінювати. AWS Budget залишається максимум $15.\n\nПісля exact ledger readback і повторного preflight дозволяю одним durable запуском опублікувати максимум два immutable single-platform images: repaired adaptive-host \`${imageDigest}\` з tag \`${proposal.repairedAdaptiveHostImage.remoteTag}\` і campaign-bound validator \`${validator.imageDigest}\` з tag \`${validator.remoteTag}\`; потім виконати рівно один technical E2E для new campaign \`${targetCampaign}\` у точних межах proposal.\n\nДозволяю максимум 8 writes для чотирьох existing managed policies, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject і до 8 staged CloudFormation deployments, кожен максимум з одного template PutObject, одного CreateChangeSet і одного ExecuteChangeSet після strict two-view review. Finalizer ZIP прийняти лише як exact no-write adoption.\n\nПеред routing і paid mutations обов'язково повторно перевірити ledger headroom, exact image digests, target host evidence, final cross-plane bindings та exact 40/8 pilot lineage. Після PASS дозволяю один routing insert, максимум чотири operator mutations, рівно один parent workflow start, cloud monitoring і version-pinned verification усіх шести stages. Combined reservation максимум 999440 microUSD; adaptive child максимум 167000; workers максимум 2; runtime window 3600 секунд із lead 1200, мінімум 3000 секунд перед paid mutation і 64 watchdog calls.\n\nCampaign \`${failedCampaign}\` не redrive/refund/re-register/restart. Без additional campaigns, automatic mutation retries, manual Lambda invocations, IAM expansion, per-campaign budget/concurrency increase або repeated workflow start. Перед кожною mutation зберігати durable intent; після uncertain call — лише read-only reconciliation. Зупинитися лише при потребі мого прямого втручання або після terminal E2E verification. Цей запуск не є dissertation evidence.\n`;
writeFileSync(join(out,'approval-request.txt'),prompt,{flag:'wx'});
console.log(JSON.stringify({status:'READY_FOR_APPROVAL',approvalId,manifestHash,proposalHash,qualifiedPacketHash,sourceInventoryHash,diagnosticEvidenceHash,preflightHash,
 adaptiveHostImageDigest:imageDigest,validatorImageDigest:validator.imageDigest,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
