import assert from 'node:assert/strict';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {adaptiveEquationProcess,adaptiveEquationSources} from '../lib/adaptive-equation-process.js';
import {inspectAdaptiveScientificExecution,reduceAdaptiveScientificExecution} from '../lib/adaptive-scientific-finalization.js';
import {loadLocalLineageFixture,localEvidencePath} from './adaptive-lineage-local-fixture.js';
async function main(){
 assert.equal(process.argv.length,4);const fixturePath=localEvidencePath(process.argv[2]),out=localEvidencePath(process.argv[3]),root=resolve(__dirname,'../..');
 const load=async(path:string)=>JSON.parse(await readFile(path,'utf8')),f=await loadLocalLineageFixture(fixturePath,await load(join(dirname(fixturePath),'parent.json'))),
  options=await load(join(dirname(fixturePath),'options.json')),lineage=await load(join(dirname(fixturePath),'source-verification.json'));
 const workerProof=await load(join(out,'verification.json'));assert.equal(workerProof.sourceBundleSupplied,true);assert.equal(workerProof.cloud,false);assert.equal(workerProof.attempts,2);
 const canonical=await readFile(join(out,'session.json'),'utf8'),state=JSON.parse(canonical),initial=await readFile(join(out,'initial-session.json')),
  pins:Record<string,string>={},equationPins:Record<string,string>={},dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll');
 for(const n of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));
 const controller=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 for(const name of adaptiveEquationSources)equationPins[name]=contentHash(await readFile(join(root,'python',name)));
 const equation=adaptiveEquationProcess({python:join(root,'.venv/Scripts/python.exe'),root:join(root,'python'),pins:equationPins});
 const dispatches=new Map<string,string>(),receipts=new Map<string,string>(),objects=new Map<string,Buffer>();
 for(let i=0;i<2;i++){
  const raw=await readFile(join(out,`dispatch-${i}.json`),'utf8'),d=JSON.parse(raw),receipt=await readFile(join(out,`acceptance-${i}.json`),'utf8'),a=JSON.parse(receipt);
  dispatches.set(d.token,raw);receipts.set(d.token,receipt);objects.set(JSON.stringify([d.input.key,d.input.version]),await readFile(join(out,'input.json')));
  objects.set(JSON.stringify([a.result.key,a.result.version]),await readFile(join(out,`result-${i}.json`)));
 }
 const d=JSON.parse([...dispatches.values()][0]),scope={campaign:d.campaign,initialSessionHash:contentHash(initial),lineageHash:lineage.lineageHash,runtimeInventoryHash:contentHash(Buffer.from(JSON.stringify(workerProof.workerPins))),
  validatorSourceHash:equation.sourceHash,runtime:d.runtime,executionEnvironment:'local-simulation' as const};
 const ports={parent:f.ports,equation,sessions:{inspect:async()=>{
  const checked=JSON.parse(await controller(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'inspect',State:state}),new AbortController().signal));assert.equal(JSON.stringify(checked.State),canonical);
  return {canonical,digest:contentHash(Buffer.from(canonical)),initialDigest:contentHash(initial),summary:{} as any};},
  inspectEffect:async(_c:string,_k:any,t:string)=>{const raw=dispatches.get(t);if(!raw)throw Error('missing fixture dispatch');return {canonical:raw,digest:contentHash(Buffer.from(raw)),createdAt:Math.floor(Date.now()/1000)};}},
  receipts:{read:async(_c:string,t:string)=>receipts.get(t)??null,putOnce:async()=>{throw Error('finalizer cannot write');}},
  read:async(r:any)=>{const bytes=objects.get(JSON.stringify([r.key,r.version]));if(!bytes)throw Error('missing fixture object');return Buffer.from(bytes);},
  observe:async(raw:string,taskId:string)=>{const x=JSON.parse(raw);return {taskArn:taskId,clusterArn:x.runtime.cluster,taskDefinitionArn:x.runtime.taskDefinition,startedBy:x.token,
   createdAt:new Date((x.deadline-x.runtime.taskSeconds)*1000),lastStatus:'STOPPED',cpu:'1024',memory:'2048',launchType:'FARGATE' as const,
   containers:[{name:'worker',imageDigest:x.runtime.imageDigest,lastStatus:'STOPPED',exitCode:0}],tags:Object.entries({AdaptiveCampaignId:x.campaign,AdaptiveAttemptId:x.token,
    AdaptivePlanHash:x.planHash,AdaptiveDispatchHash:contentHash(Buffer.from(raw)),AdaptiveEpochId:x.epochId,AdaptiveConfigurationHash:x.configurationHash}).map(([key,value])=>({key,value}))};}};
 const accepted=await inspectAdaptiveScientificExecution(f.body,options,scope,ports,new AbortController().signal),reduction=reduceAdaptiveScientificExecution(accepted);
 assert.equal(JSON.parse(reduction.canonical).datasetSplit,'test');assert.equal(JSON.parse(reduction.canonical).discreteLog,'23');
 await writeFile(join(out,'scientific-execution.json'),accepted.canonical,{flag:'wx'});await writeFile(join(out,'scientific-reduction.json'),reduction.canonical,{flag:'wx'});
 const sourcePins:Record<string,string>={};for(const name of ['infra/lib/adaptive-scientific-lineage.ts','infra/lib/adaptive-scientific-finalization.ts','infra/lib/adaptive-result-collector.ts',
  'infra/scripts/verify-adaptive-worker-local.ts','infra/scripts/verify-adaptive-scientific-finalization-local.ts'])sourcePins[name]=contentHash(await readFile(join(root,name)));
 const proof={status:'PASS_LOCAL_ADAPTIVE_SIX_STAGE_DATA_CHAIN',awsCalls:0,parentStoreAndEcsSimulated:true,fourUpstreamStages:'saved-fixture-real-semantic-replay',
  actualNewWorkers:2,actualControllerValidation:true,independentEquation:true,contextSplit:'test',discreteLog:'23',sourcePins,fixtureHash:f.rawHash,
  lineageHash:scope.lineageHash,executionHash:accepted.sha256,reductionHash:reduction.sha256,billingVerified:false,scientificComparison:false};
 await writeFile(join(out,'scientific-finalization-verification.json'),JSON.stringify(proof,null,2),{flag:'wx'});console.log(JSON.stringify({out,...proof}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
