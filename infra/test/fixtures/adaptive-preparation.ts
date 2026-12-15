import {readFile,readdir} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {adaptiveControllerProcess} from '../../lib/adaptive-controller-process.js';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import type {AdaptiveScientificPreparation} from '../../lib/adaptive-scientific-preparation.js';
import {lineageFixture} from './adaptive-scientific.js';
import {h} from './adaptive-result.js';
export async function localPreparationProcessor(){
 const root=resolve('..'),dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),pins:Record<string,string>={};
 for(const n of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));
 return {pins,processor:adaptiveControllerProcess({dotnet:process.platform==='win32'?join(process.env.ProgramFiles!,'dotnet/dotnet.exe'):'/usr/bin/dotnet',dll,cwd:root,timeoutMs:10000,pins})};
}
export async function preparationFixture(){
 const up=await lineageFixture(),{processor,pins}=await localPreparationProcessor();
 const spec:AdaptiveScientificPreparation={campaign:'adaptive-prepared-fixture',deadline:2000,runtime:up.f.d.runtime,runtimeInventoryHash:h('d'),validatorSourceHash:h('f'),
  controller:{functionVersion:'1',executionName:'prepared-fixture'},gateway:{roleId:'AROA'+'A'.repeat(17),functionVersion:'1',urlDomain:'fixture.lambda-url.us-east-1.on.aws'},
  watchdog:{functionVersion:'1',existingCampaigns:[]},maximumTicks:8,maximumSamples:64,progressIntervalMilliseconds:1000,
  cost:{evidenceHash:h('f'),fixedMicroUsd:100,perTickMicroUsd:10,perStartMicroUsd:100,maximumMicroUsd:10000},
  scheduler:{intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:500},
  initial:{logicalPartitions:2,maximumWorkers:2,maximumStarts:4,workerCount:1,batchSize:16,taskAllocation:2,restartLimit:3,
   bounds:{MaximumWorkers:2},telemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}}};
 return {...up,spec,processor,pins};
}
