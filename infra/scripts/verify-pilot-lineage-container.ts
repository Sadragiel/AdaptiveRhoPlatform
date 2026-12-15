/** Network-disabled exact-artifact replay entry. This script is bundled and
 * mounted read-only into the repaired adaptive-host image; it creates no AWS
 * client and writes no file. Parent acceptance metadata is explicitly
 * synthetic, while every upstream byte is the exact version-pinned capture. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {prepareAdaptiveScientificCampaign,type AdaptiveScientificPreparation} from '../lib/adaptive-scientific-preparation.js';

const h=(c:string)=>'sha256:'+c.repeat(64);
async function main(){
 assert.equal(process.argv.length,3);const raw=await readFile(process.argv[2]),f=JSON.parse(raw.toString());
 assert.equal(f.schemaVersion,'LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1');assert.equal(f.cloud,false);assert.equal(f.parentStoreSimulated,true);
 assert.equal(f.verdicts?.length,4);const now=Math.floor(Date.now()/1000),canonical=JSON.stringify({kind:'SYNTHETIC_PARENT',campaign:f.campaign,deadline:now+3600}),
 snapshot={registration:{campaignId:f.campaign,configurationHash:f.configurationHash,
   envelope:{stages:Object.fromEntries(Object.entries(f.images).map(([stage,imageDigest])=>[stage,{imageDigest}]))}},
  state:{cancelled:false,deadline:now+3600},revision:4,canonical,digest:contentHash(Buffer.from(canonical))},
 body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:f.campaign,configuration_hash:f.configurationHash,
  dependencies:f.refs,callback_token_hash:h('0')}),
 ports={campaign:{inspect:async()=>structuredClone(snapshot)},completed:async(id:string,stage:string)=>{
   if(id!==f.campaign)throw Error('foreign parent');return structuredClone(f.refs.find((r:any)=>r.stage===stage));},
  read:async(key:string,version:string)=>{const value=f.objects[JSON.stringify([key,version])];if(typeof value!=='string')throw Error('missing exact fixture version');return Buffer.from(value,'base64');}},
 runtimeManifest=JSON.parse(await readFile('/app/host-runtime.json','utf8')),
 processor=adaptiveControllerProcess({dotnet:'/usr/bin/dotnet',dll:'/app/controller/AdaptiveRho.Cli.dll',cwd:'/tmp',timeoutMs:10000,pins:runtimeManifest.controllerPins}),
 runtime={cluster:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',taskDefinition:'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-adaptive-execution:1',
  imageDigest:h('1'),codeRevision:'b'.repeat(40),workerDllSha256:h('2'),taskRole:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-worker',
  executionRole:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-task-execution',subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
  bucket:'adaptive-rho-dev-artifacts-000000000000-us-east-1',taskSeconds:60,stopGraceSeconds:30},
 specification:AdaptiveScientificPreparation={campaign:'adaptive-pilot-offline-replay',deadline:now+1000,runtime,runtimeInventoryHash:h('3'),validatorSourceHash:h('4'),
  controller:{functionVersion:'1',executionName:'pilot-offline-replay'},gateway:{roleId:'AROA'+'A'.repeat(17),functionVersion:'1',urlDomain:'fixture.lambda-url.us-east-1.on.aws'},
  watchdog:{functionVersion:'1',existingCampaigns:[]},maximumTicks:8,maximumSamples:64,progressIntervalMilliseconds:1000,
  cost:{evidenceHash:h('5'),fixedMicroUsd:100,perTickMicroUsd:10,perStartMicroUsd:100,maximumMicroUsd:10000},
  scheduler:{intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:500},initial:{logicalPartitions:2,maximumWorkers:2,maximumStarts:4,workerCount:1,
   batchSize:16,taskAllocation:2,restartLimit:3,bounds:{MaximumWorkers:2},telemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}}},
 options={policy:'multi_criteria' as const,codeRevision:'b'.repeat(40),settings:{walk_count:64,distinguished_bits:3,max_segment_steps:1024}},
 result=await prepareAdaptiveScientificCampaign(body,options,specification,ports as any,processor,new AbortController().signal),lineage=JSON.parse(result.artifacts['lineage.json']);
 assert.equal(lineage.contextId,'ctx-0000002f2c72bdf1-000016');
 console.log(JSON.stringify({status:'PASS_NETWORK_DISABLED_EXACT_PILOT_PREPARATION',awsCalls:0,parentStoreSimulated:true,fixtureHash:contentHash(raw),
  preparationHash:contentHash(Buffer.from(result.manifest)),lineageHash:contentHash(Buffer.from(result.artifacts['lineage.json'])),contextId:lineage.contextId,datasetSplit:'test',artifactCount:Object.keys(result.artifacts).length}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
