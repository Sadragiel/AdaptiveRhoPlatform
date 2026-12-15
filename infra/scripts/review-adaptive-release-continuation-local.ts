/** LOCAL ONLY. Reads already saved evidence; no SDK/CLI/credentials/network,
 * no changes to published packages, prospective run settings or historical grants. */
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adoptAdaptivePairRelease} from '../lib/adaptive-paired-release-inputs.js';
import {patchAdaptiveWorkerImage} from '../lib/adaptive-runtime-renewal.js';
import {adaptiveReleasePhases,adaptiveReleaseDependencies,releaseHash} from '../lib/adaptive-release-transaction.js';
import {reviewAdaptiveDeadlineScenario} from '../lib/adaptive-release-timing-review.js';
assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),sources:Record<string,string>={};
const bytes=(p:string)=>{const b=readFileSync(join(root,p));sources[p]=contentHash(b);return b;},read=(p:string)=>JSON.parse(bytes(p).toString('utf8'));
const pair='artifacts/step14b/adaptive-runtime-renewal-700baad6-d3a9-4e46-b76d-4cbfa7978fb9/',
  receipt='artifacts/step14b/adaptive-paired-runtime-publication-20260917/readback-6f1c4ca8-fa0f-4f78-beae-571e645b059b/',
  baseline='artifacts/step14b/adaptive-baseline-20800217-3c7c-4ad1-aeb0-116186b95d64/';
const adopted=adoptAdaptivePairRelease({inventoryBytes:bytes(pair+'review.json'),complete:read(receipt+'complete.json'),
  images:{host:read(receipt+'host-verified.json'),worker:read(receipt+'worker-verified.json')},
  manifests:{host:bytes(pair+'host-manifest.json').toString(),worker:bytes(pair+'worker-manifest.json').toString()}});
const b=JSON.parse(bytes(baseline+'ExecutionPlane-template.json').toString().replaceAll('<ACCOUNT_ID>','000000000000')),
  patch=patchAdaptiveWorkerImage(b,releaseHash(b),'000000000000',b.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image.split('@')[1],adopted.images.worker.platformDigest);
assert.equal(patch.modified.length,1);assert.equal(patch.added.length,0);assert.equal(patch.requiresObservedTaskArn,true);
const c=read('configs/adaptive-operating-budget-review-20260917.json'),technical=read('configs/adaptive-technical-envelope.json');
assert.equal(technical.acceptance.requiresObservedOneToTwoTransition,false);assert.equal(technical.adaptive.maximumWorkerStarts,8);
assert.equal(technical.adaptive.maximumTelemetrySamplesPerWorker,8);
const scenarios=[{maximumStarts:8,dispatchDeadlineSeconds:60,controllerIntervalSeconds:30},
  {maximumStarts:8,dispatchDeadlineSeconds:120,controllerIntervalSeconds:30},
  {maximumStarts:6,dispatchDeadlineSeconds:120,controllerIntervalSeconds:30}].map(s=>reviewAdaptiveDeadlineScenario(c,s));
const lifecycle=bytes('infra/lib/adaptive-task-lifecycle.ts').toString(),worker=bytes('infra/lib/adaptive-worker-host.ts').toString();
assert(lifecycle.includes('deadline:Math.min(p.DeadlineUnixSeconds,now+this.runtime.taskSeconds)'));
assert(worker.includes('Math.min(d.runtime.taskSeconds*1000,d.deadline*1000-Date.now())'));
for(const f of ['adaptive-release-transaction','adaptive-paired-release-inputs','adaptive-release-timing-review','adaptive-runtime-renewal',
  'adaptive-operating-estimate','adaptive-cost-inventory','execution-envelope','adaptive-worker-limits','adaptive-controller-deployment'])bytes('infra/lib/'+f+'.ts');
bytes('infra/scripts/support/adaptive-release-file-journal.ts');bytes('infra/scripts/review-adaptive-release-continuation-local.ts');
const out=join(art,'adaptive-release-continuation-local-'+randomUUID());mkdirSync(out);
function save(name:string,value:unknown){const raw=JSON.stringify(value,null,2)+'\n';assert(!/\b(?!000000000000\b)[0-9]{12}\b/.test(raw));
 const fd=openSync(join(out,name),'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}}
save('published-pair-inputs.json',adopted);save('worker-template.normalized-NOT-DEPLOYABLE.json',patch.template);
const result={at:new Date().toISOString(),status:'PASS_LOCAL_PROTOCOL_AND_HISTORICAL_RECEIPT_ADOPTION',awsAccountCalls:0,awsWrites:0,sourceHashes:sources,
  pairedInputs:adopted,normalizedPreviewOnly:true,firstPhase:{modified:patch.modified,added:patch.added,removed:patch.removed,retainedReplacements:patch.retainedReplacements,
    templateHashNormalized:patch.templateHash,requiresActualWorkerArnReadback:true},
  deploymentPhases:adaptiveReleasePhases.map(phase=>({phase,dependencies:adaptiveReleaseDependencies[phase]})),
  mutationTransportImplemented:false,completeGroupRunnerReady:false,allPhaseAdaptersIntegrated:false,
  timingEvidence:{dispatchDeadlineStartsBeforeTaskLaunch:true,taskSecondsCurrently:60,requiresObservedScaleUp:false,
    scenarios,scenarioSettingsApplied:false,awaitingUserDecision:true},
  deploymentAuthorized:false,activationAuthorized:false,fundingAuthorized:false,launchAuthorized:false,fullFinancialReviewPassed:false};
save('review.json',result);console.log(JSON.stringify({out:relative(root,out),...result.firstPhase,
  timing:scenarios.map(s=>({choice:s.choice,modelMicroUsd:s.modelMicroUsd,fitsExistingReserve:s.fitsExistingReserve,progressIntervalMilliseconds:s.progressIntervalMilliseconds})),
  awsAccountCalls:0,awsWrites:0,completeGroupRunnerReady:false},null,2));
