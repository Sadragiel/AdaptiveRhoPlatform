/** Local immutable recovery proposal for the adaptive capsule/operator rate-ID
 * mismatch proven by the 20261110220000 technical E2E. No AWS calls/writes. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {researchFastPathQualifiedRateIdV2} from '../lib/research-fast-path-adaptive-parent-binding.js';

const root=resolve(__dirname,'../..'),base='artifacts/research-fast-path/20261009-simplified-path';
const out=join(root,base,'local-qualification-20261110/adaptive-parent-registration-rate-recovery-proposal-20261110');
assert(!existsSync(out));mkdirSync(out,{recursive:true});
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return sha(bytes);};
const failedCampaign='v2-adaptive-e2e-20261110220000',targetCampaign='v2-adaptive-e2e-20261110223000';
const diagnostic={schemaVersion:'research-fast-path.adaptive-parent-registration-rate-diagnostic.1',failedCampaign,
 observedAt:'2026-11-10T20:28:39.319Z',parentExecutionStatus:'FAILED',failedState:'DispatchExecution',
 completedScientificStages:['generation','evaluation','training','selection'],
 failure:{lambdaVersion:'28',requestId:'b4f5d024-0a50-476a-8e90-c87cc36fbd0e',error:'RuntimeError',message:'adaptive launch failed'},
 capsule:{rateId:'aws-public-technical-e2e-20261109-adaptive-binding',parentRegistrationIdentityHash:'sha256:e1087b7a0ebbee54d72027727612645f30ee4867f096fbf3a04ccf9b8206f0f5'},
 actualRegistration:{rateId:researchFastPathQualifiedRateIdV2,parentRegistrationIdentityHash:'sha256:1a4535d634db2bb1bd86c54efafe89ca5259ac472afebfbcaed1ca085aafe3f9'},
 rootCause:'The adaptive capsule builder and the scientific operator continuation used different hard-coded rate IDs, so the exact parent registration identity could never match.',
 writeBoundary:'Failure occurred at the exact parent registration identity check before adaptive admission, registry publication, controller funding or adaptive workflow start.',
 recoveryInvariant:'One shared qualified rate ID must build both documents, and operator preflight must recompute and compare the capsule parentRegistrationIdentityHash before routing or paid mutations.',
 historicalCampaignRedrive:false,awsWrites:0};
const diagnosticEvidence=save('diagnostic-evidence.json',diagnostic);
const sources=['infra/lib/research-fast-path-adaptive-parent-binding.ts','infra/lib/adaptive-launch-coordinator.ts',
 'infra/scripts/run-research-fast-path-qualified-adaptive-binding.ts','infra/scripts/prepare-research-fast-path-step5-continuation.ts',
 'infra/scripts/scientific-operator.ts','infra/test/research-fast-path-adaptive-parent-binding.test.ts',
 'infra/test/adaptive-launch-coordinator.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',files:Object.fromEntries(sources.slice().sort().map(path=>[path,sha(readFileSync(join(root,path)))]))};
const sourceInventoryHash=save('source-inventory.json',inventory),approvalId='RESEARCH-FAST-PATH-ADAPTIVE-PARENT-REGISTRATION-RATE-REPAIR-AND-E2E-20261110';
const proposal={schemaVersion:'research-fast-path.adaptive-parent-registration-rate-recovery.1',approvalId,failedCampaign,targetCampaign,
 diagnosticEvidence,sourceInventoryHash,repair:{sharedRateId:researchFastPathQualifiedRateIdV2,capsuleAndOperatorSingleSource:true,
  exactPrewriteParentRegistrationIdentityCheck:true,mixedOrHistoricalRateIdFailClosed:true},
 validation:{targetedTests:{passed:14,failed:0},typescriptBuild:'PASS',cdkSynth:'PASS'},
 execution:{locallyMaterializeOneContentAddressedQualifiedPacketBeforeWrites:true,freshReadOnlyPreflight:true,
  validatorImagePublicationsMaximum:1,managedPolicyWritesMaximum:8,settingsPutObjectMaximum:7,scientificLaunchPlanPutObjectMaximum:1,
  launchCapsulePutObjectMaximum:1,stagedDeploymentsMaximum:8,templatePutObjectMaximum:8,createChangeSetMaximum:8,
  executeChangeSetMaximum:8,routingInsertMaximum:1,operatorMutationsMaximum:4,parentWorkflowStarts:1},
 bounds:{awsBudgetUsd:15,combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000,simultaneousWorkers:2,
  approvalValiditySeconds:604800,runtimeWindowSeconds:3600,futureStartLeadSeconds:1200,minimumRemainingBeforeStartSeconds:3000,watchdogCalls:64},
 durability:{intentBeforeMutation:true,uncertainMutationReadOnlyReconciliationOnly:true,automaticMutationRetries:false},
 prohibitions:{historicalCampaignRedrive:true,manualLambdaInvocation:true,additionalCampaigns:true,iamActionOrResourceExpansion:true,budgetOrConcurrencyIncrease:true}};
const proposalHash=save('packet.json',proposal);
const manifestHash=save('manifest.json',{schemaVersion:'research-fast-path.adaptive-parent-registration-rate-recovery-manifest.1',approvalId,
 proposalHash,sourceInventoryHash,diagnosticEvidence,targetCampaign,awsCalls:0,awsWrites:0});
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, packet \`${proposalHash}\`, source inventory \`${sourceInventoryHash}\` і diagnostic evidence \`${diagnosticEvidence}\`.\n\nПриймаю доведену причину: capsule використала rate ID \`aws-public-technical-e2e-20261109-adaptive-binding\`, а exact operator registration — \`${researchFastPathQualifiedRateIdV2}\`; тому parent-registration identity hashes не збіглися і adaptive launch fail-closed зупинився до adaptive funding/start.\n\nДозволяю локально матеріалізувати один content-addressed qualified packet із єдиним shared rate ID, виконати fresh read-only preflight і одним durable запуском виконати repair та один technical E2E для campaign \`${targetCampaign}\` у точних межах packet: максимум одна validator image publication, 8 managed-policy writes, 7 settings PutObject, 1 scientific launch-plan PutObject, 1 launch-capsule PutObject, 8 строго reviewed staged deployments, 1 routing insert, максимум 4 operator mutations і рівно 1 parent workflow start.\n\nДо routing і paid mutations обов'язково recompute exact parentRegistrationIdentityHash із operator budget та вимагати його рівність capsule. Historical або mixed rate ID відхиляти fail-closed.\n\nAWS Budget — максимум $15; combined reservation — максимум 999440 microUSD; adaptive child — максимум 167000 microUSD; workers — максимум 2. Approval validity — 604800 секунд; runtime window — рівно 3600 секунд із lead 1200 секунд, мінімум 3000 секунд перед StartExecution і 64 watchdog calls.\n\nFailed campaign \`${failedCampaign}\` не redrive-ити, не перефінансовувати, не перереєстровувати й не запускати повторно. Без automatic mutation retries, ручних Lambda invocations, розширення IAM actions/resources, додаткових campaigns, збільшення budget/concurrency або повторного workflow start. Після uncertain AWS call — лише read-only reconciliation.`;
writeFileSync(join(out,'approval-prompt.md'),prompt+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_PROPOSAL',approvalId,manifestHash,proposalHash,sourceInventoryHash,diagnosticEvidence,
 targetCampaign,directory:relative(root,out).replaceAll('\\','/'),awsWrites:0},null,2));
