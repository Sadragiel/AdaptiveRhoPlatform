/** No AWS/network/CLI/Docker calls. Existing local controller binary only;
 * synthetic accepted-parent ports are explicitly NOT scientific/AWS evidence. */
import assert from 'node:assert/strict';import {readFileSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adoptApprovedAdaptiveTiming,projectApprovedAdaptivePreparationTiming,projectApprovedAdaptiveRuntimeTiming,approvedAdaptiveBudgetDraft} from '../lib/adaptive-approved-timing.js';
import {adoptAdaptivePairRelease} from '../lib/adaptive-paired-release-inputs.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {allocateAdaptiveAdmissionBudget} from '../lib/adaptive-admission-budget.js';
import {preparationFixture} from '../test/fixtures/adaptive-preparation.js';
import {signal,clock} from '../test/fixtures/adaptive-scientific.js';
async function main(){
  assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),sources:Record<string,string>={};
  const bytes=(p:string)=>{const b=readFileSync(join(root,p));sources[p]=contentHash(b);return b;},read=(p:string)=>JSON.parse(bytes(p).toString());
  const i={decision:bytes('configs/adaptive-technical-envelope-6x120-20260917.json'),prior:bytes('configs/adaptive-technical-envelope.json'),
    operating:bytes('configs/adaptive-operating-budget-review-20260917.json')},review=adoptApprovedAdaptiveTiming(i);
  const inventory='artifacts/step14b/adaptive-runtime-renewal-700baad6-d3a9-4e46-b76d-4cbfa7978fb9/',
    receipt='artifacts/step14b/adaptive-paired-runtime-publication-20260917/readback-6f1c4ca8-fa0f-4f78-beae-571e645b059b/';
  const pair=adoptAdaptivePairRelease({inventoryBytes:bytes(inventory+'review.json'),complete:read(receipt+'complete.json'),
    images:{host:read(receipt+'host-verified.json'),worker:read(receipt+'worker-verified.json')},
    manifests:{host:bytes(inventory+'host-manifest.json').toString(),worker:bytes(inventory+'worker-manifest.json').toString()}});
  const pins=read(inventory+'review.json').pins,packageProofs:Record<string,unknown>={};
  for(const kind of ['host','worker']){
    const pin=pins[kind],folder='artifacts/step14b/'+pin.folder+'/',p=read(folder+'package.json'),qa=read(folder+pin.qa);
    assert.equal(sources[folder+'package.json'],pin.packageHash);assert.equal(sources[folder+pin.qa],pin.qaHash);
    for(const [file,h]of Object.entries(p.hashes))assert.equal(contentHash(readFileSync(join(root,folder,file))),h,'packaged file drift: '+file);
    for(const [file,h]of Object.entries(qa.sourcePins??{}))assert.equal(contentHash(readFileSync(join(root,file))),h,'published runtime source drift: '+file);
    packageProofs[kind]={packageHash:pin.packageHash,qaHash:pin.qaHash,packageFilesUnchanged:true,
      pinnedSourceCount:Object.keys(qa.sourcePins??{}).length,pinnedSourcesUnchanged:true,rebuilt:false,republished:false};
  }
  const prior=JSON.parse(bytes('artifacts/step14b/adaptive-retained-host-release-20260917/verified.json').toString().replaceAll('<ACCOUNT_ID>','000000000000')),
    runtimeDraft=projectApprovedAdaptiveRuntimeTiming(adaptiveRegistryDeployment(prior.readback.profile),i);
  // Do not create a deployable new task reference before real revision readback.
  const runtimeProjection={decisionHash:runtimeDraft.decisionHash,oldTaskSeconds:prior.readback.profile.runtime.taskSeconds,
    proposedTaskSeconds:runtimeDraft.profile.runtime.taskSeconds,stopGraceSeconds:runtimeDraft.profile.runtime.stopGraceSeconds,
    requiresObservedNewTaskArn:true,requiresRenewedInventory:true,normalizedHistoricalProfileOnly:true,deployable:false};
  const f=await preparationFixture();f.spec.initial.maximumStarts=8;f.spec.deadline=2500;
  f.spec.scheduler={intervalSeconds:30,taskTimeoutSeconds:125,workflowTimeoutSeconds:1335};
  const projected=projectApprovedAdaptivePreparationTiming(f.spec,i),spec=projected.specification,
    prepared=await prepareAdaptiveScientificCampaign(f.body,f.options,spec,f.ports,f.processor,signal,clock),
    controller=JSON.parse(prepared.artifacts['controller-scope.json']),session=JSON.parse(prepared.artifacts['initial-session.json']);
  const budget=approvedAdaptiveBudgetDraft(i,spec,1000,{id:'SYNTHETIC_LOCAL_ONLY_NOT_FRESH_PRICES',validUntilEpochSeconds:3000,
    cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2}),
    allocation=allocateAdaptiveAdmissionBudget(budget,controller,review.scenario.parentReserveMicroUsd,1001);
  assert.equal(allocation.modelMinimumMicroUsd,review.scenario.modelMicroUsd);assert.equal(allocation.combinedReservedMicroUsd,999440);
  assert.equal(session.Campaign.Boundary.Plan.MaximumTotalStarts,6);assert.equal(session.Telemetry.Policy.MaximumAgeMilliseconds,50000);
  const artifactHashes=Object.fromEntries(Object.entries(prepared.artifacts).map(([name,raw])=>[name,contentHash(Buffer.from(raw))]));
  for(const name of ['infra/lib/adaptive-approved-timing.ts','infra/lib/adaptive-runtime-renewal.ts','infra/lib/adaptive-operational-binding.ts',
    'infra/lib/adaptive-release-timing-review.ts','infra/lib/adaptive-scientific-preparation.ts','infra/lib/adaptive-admission-budget.ts',
    'infra/test/adaptive-approved-timing.test.ts','infra/scripts/review-adaptive-approved-timing-local.ts',
    'architecture/decisions/0142-six-start-120-second-local-envelope.md'])bytes(name);
  const out=join(root,'artifacts/step14b/adaptive-approved-timing-local-'+randomUUID());mkdirSync(out);
  function save(name:string,value:unknown){const raw=JSON.stringify(value,null,2)+'\n';
    assert(!/\b(?!000000000000\b)[0-9]{12}\b/.test(raw),'non-normalized account-like identifier');
    const fd=openSync(join(out,name),'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}}
  save('accepted-envelope.json',review.decision);save('historical-pair-inputs.json',pair);
  save('synthetic-preparation-NOT-RUNNABLE.json',{specification:spec,prepared,budget,allocation,
    realControllerProcess:true,controllerFilePins:f.pins,syntheticParentAndClock:true,notScientificResults:true,launchAuthorized:false});
  const result={schemaVersion:'14B.adaptive-approved-timing-local.1',at:new Date().toISOString(),status:'PASS_LOCAL_APPROVED_6_START_120_SECOND_BINDING',
    awsAccountCalls:0,awsWrites:0,sourceHashes:sources,decisionHash:review.decisionHash,costEvidenceHash:review.evidenceHash,
    priorEnvelopeUnchanged:true,historicalPairAdoptionPassed:true,packageProofs,runtimeProjection,
    syntheticIntegration:{realCSharp:true,funded:false,maximumStarts:6,initialWorkers:1,maximumConcurrentWorkers:2,taskSeconds:120,
      maximumSamples:8,progressIntervalMilliseconds:20000,telemetryAgeAllowanceMilliseconds:50000,
      admissionAllocation:allocation,artifactHashes,controllerFilePins:f.pins},
    scenario:review.scenario,fullFinancialReviewPassed:false,liveStartupOrScalingProven:false,
    outstanding:['Concrete phased AWS runner/readback integration','Full service-volume and monthly/background financial review',
      'Final scheduler and campaign/callback window freeze; finite ticks do not guarantee all cold-start scenarios',
      'Actual new task/version readbacks, runtime inventory and immutable launch capsule','Grouped AWS deployment approval, then separate bounded-run approval'],
    userTimingDecisionPending:false,completeGroupRunnerReady:false,step14BComplete:false,
    publicationAuthorized:false,deploymentAuthorized:false,activationAuthorized:false,fundingAuthorized:false,launchAuthorized:false};
  save('review.json',result);console.log(JSON.stringify({out:relative(root,out),status:result.status,decisionHash:result.decisionHash,
    adaptiveModelMicroUsd:allocation.modelMinimumMicroUsd,combinedReserveMicroUsd:allocation.combinedReservedMicroUsd,
    packageProofs,awsWrites:0,step14BComplete:false},null,2));
}
main().catch(e=>{console.error('LOCAL_APPROVED_TIMING_FAILED',e?.message);process.exitCode=1;});
