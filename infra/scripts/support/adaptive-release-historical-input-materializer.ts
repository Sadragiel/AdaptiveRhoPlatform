/** Local-only transfer of one exact historical predecessor bundle into a new
 * continuation store. The caller must already have validated the whole packet;
 * this module independently pins the one-hop compact receipt chain and copies
 * canonical bytes with create-only semantics. */
import assert from 'node:assert/strict';
import {constants,copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveReleaseDependencies,releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {ExternalReleaseDependency,HistoricalReleaseDependency} from '../../lib/adaptive-release-group.js';
import {AdaptiveReleaseEvidenceJournal,AdaptiveReleaseFileJournal,restoreAdaptiveReleaseEvidence} from './adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';

function compact(phase:ReleasePhase,value:HistoricalReleaseDependency):ExternalReleaseDependency {
  return {schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:value.completion.templateHash,
    readbackHash:releaseHash({qualifiedReadbackHash:value.completion.qualifiedReadbackHash,
      retainedResourceReadbackHash:value.completion.retainedResourceReadbackHash}),approvalEvidenceHash:value.completion.planHash};
}
function validatePair(phase:ReleasePhase,value:HistoricalReleaseDependency){
  assert.equal(value.schemaVersion,'14B.historical-release-dependency.1');assert.equal(value.phase,phase);assert.equal(value.plan.phase,phase);
  assert.equal(releaseHash(value.plan),value.completion.planHash,'historical plan/completion mismatch');
  assert.equal(value.plan.inputHash.match(/^sha256:[a-f0-9]{64}$/)?.[0],value.plan.inputHash,'historical input hash malformed');
  assert.equal(value.plan.templateHash,value.completion.templateHash,'historical template mismatch');
  assert.equal(value.plan.otherStackHash,value.completion.otherStackHash,'historical opposite-stack mismatch');
  assert.equal(value.completion.activeResourcesAbsent,true);assert.equal(value.completion.stackStatus,'UPDATE_COMPLETE');
}

function validateHistoricalGraph(historical:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>,
 external:Partial<Record<ReleasePhase,ExternalReleaseDependency>>){
 const roots=Object.keys(external) as ReleasePhase[],reachable=new Set<ReleasePhase>(),queue=[...roots];
 assert(roots.length>0,'historical external boundary is empty');
 while(queue.length){const phase=queue.shift()!;if(reachable.has(phase))continue;reachable.add(phase);
  const value=historical[phase];assert(value,'historical boundary predecessor missing: '+phase);validatePair(phase,value);
  const adopted=value.adoptedDependencies??{},used=new Set<ReleasePhase>();
  assert.deepEqual(Object.keys(value.plan.dependencyReceipts).sort(),[...adaptiveReleaseDependencies[phase]].sort(),'historical dependency set changed: '+phase);
  for(const dependency of adaptiveReleaseDependencies[phase]){const predecessor=historical[dependency];assert(predecessor,'historical predecessor missing: '+dependency);
   validatePair(dependency,predecessor);const actual:string=value.plan.dependencyReceipts[dependency],direct:string=releaseHash(predecessor.completion),receipt=adopted[dependency];
   if(actual===direct)assert(!receipt,'surplus adopted historical dependency: '+dependency);
   else {assert(receipt,'historical receipt chain mismatch: '+dependency);assert.deepEqual(receipt,compact(dependency,predecessor),'historical adopted receipt changed: '+dependency);
    assert.equal(actual,releaseHash(receipt),'historical adopted receipt hash changed: '+dependency);used.add(dependency);}
   queue.push(dependency);
  }
  assert.deepEqual(Object.keys(adopted).sort(),[...used].sort(),'historical adopted dependency set is not exact: '+phase);
 }
 assert.deepEqual(Object.keys(historical).sort(),[...reachable].sort(),'historical dependency set is not the exact external ancestry');
 for(const phase of roots){const value=historical[phase]!;assert.deepEqual(external[phase],compact(phase,value),'historical external boundary changed: '+phase);}
}

function matchingReadback(sourceEvidence:string,phase:ReleasePhase,dependency:HistoricalReleaseDependency,account:string){
 const prefix=`${phase}-readback-`,matches:{name:string;bytes:Buffer;readback:any}[]=[];
 for(const name of readdirSync(sourceEvidence).filter(value=>value.startsWith(prefix)&&value.endsWith('.json'))){
  const file=join(sourceEvidence,name),info=lstatSync(file);assert(info.isFile()&&!info.isSymbolicLink(),'linked historical readback refused');
  assert(info.size<=4_000_000,'historical readback oversized');const bytes=readFileSync(file),raw=bytes.toString('utf8'),record=JSON.parse(raw);
  assert.equal(JSON.stringify(record)+'\n',raw,'noncanonical historical readback');const rebound:any=restoreAdaptiveReleaseEvidence(record?.readback,account);
  if(rebound?.qualified&&rebound?.retained&&releaseHash(rebound.qualified)===dependency.completion.qualifiedReadbackHash&&
    releaseHash(rebound.retained)===dependency.completion.retainedResourceReadbackHash)matches.push({name,bytes,readback:rebound});
 }
 assert.equal(matches.length,1,'missing or ambiguous historical readback evidence: '+phase);return matches[0];
}

/** Atomically materialize the exact immutable input/readback closure needed by
 * a continuation. The complete historical graph and compact external boundary
 * are independently checked before the first target byte is created. */
export function materializeAdaptiveHistoricalClosure(options:{account:string;
 historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
 externalDependencies:Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
 inputPhases:readonly ReleasePhase[];readbackPhases:readonly ReleasePhase[];
 sourceInputDirectory:string;sourceEvidenceDirectory:string;targetInputDirectory:string;targetEvidenceDirectory:string}){
 assert.match(options.account,/^\d{12}$/);validateHistoricalGraph(options.historicalDependencies,options.externalDependencies);
 const inputPhases=[...options.inputPhases],readbackPhases=[...options.readbackPhases];
 assert(inputPhases.length>0&&new Set(inputPhases).size===inputPhases.length,'empty or duplicate historical input closure');
 assert(readbackPhases.length>0&&new Set(readbackPhases).size===readbackPhases.length,'empty or duplicate historical readback closure');
 for(const phase of [...inputPhases,...readbackPhases])assert(options.historicalDependencies[phase],'closure phase is not cryptographically linked: '+phase);
 const sourceInputs=resolve(options.sourceInputDirectory),sourceEvidence=resolve(options.sourceEvidenceDirectory),
  targetInputs=resolve(options.targetInputDirectory),targetEvidence=resolve(options.targetEvidenceDirectory);
 for(const directory of [sourceInputs,sourceEvidence]){const info=lstatSync(directory);assert(info.isDirectory()&&!info.isSymbolicLink(),'historical source directory is not a real directory');}
 for(const directory of [targetInputs,targetEvidence]){mkdirSync(directory,{recursive:true});const info=lstatSync(directory);assert(info.isDirectory()&&!info.isSymbolicLink(),'historical target directory is not a real directory');assert.deepEqual(readdirSync(directory),[],'historical target directory is not empty');}

 const sourceStore=new AdaptiveReleaseInputStore(sourceInputs),preparedInputs=inputPhases.map(phase=>{const dependency=options.historicalDependencies[phase]!,
  filename=`${phase}-${dependency.plan.inputHash.slice(7)}.json`,source=join(sourceInputs,filename),target=join(targetInputs,filename);
  assert(existsSync(source),'historical input missing: '+phase);const info=lstatSync(source);assert(info.isFile()&&!info.isSymbolicLink(),'linked historical input refused');
  const input=sourceStore.load(phase,dependency.plan.inputHash,options.account),bytes=readFileSync(source);return {phase,dependency,filename,source,target,input,bytes};});
 const preparedReadbacks=readbackPhases.map(phase=>{const dependency=options.historicalDependencies[phase]!,match=matchingReadback(sourceEvidence,phase,dependency,options.account);
  return {phase,dependency,...match,source:join(sourceEvidence,match.name),target:join(targetEvidence,match.name)};});

 for(const item of preparedInputs)copyFileSync(item.source,item.target,constants.COPYFILE_EXCL);
 for(const item of preparedReadbacks)copyFileSync(item.source,item.target,constants.COPYFILE_EXCL);
 assert.deepEqual(readdirSync(targetInputs).sort(),preparedInputs.map(x=>x.filename).sort(),'unexpected materialized historical input set');
 assert.deepEqual(readdirSync(targetEvidence).sort(),preparedReadbacks.map(x=>x.name).sort(),'unexpected materialized historical evidence set');
 const targetStore=new AdaptiveReleaseInputStore(targetInputs),targetJournal=new AdaptiveReleaseEvidenceJournal(targetEvidence);
 for(const item of preparedInputs){assert.equal(contentHash(readFileSync(item.target)),contentHash(item.bytes),'historical input bytes changed during materialization');
  assert.deepEqual(targetStore.load(item.phase,item.dependency.plan.inputHash,options.account),item.input,'materialized historical input changed');}
 for(const item of preparedReadbacks){assert.equal(contentHash(readFileSync(item.target)),contentHash(item.bytes),'historical readback bytes changed during materialization');
  assert.deepEqual(targetJournal.loadPhaseReadback(item.phase,item.dependency.completion,options.account),item.readback,'materialized historical readback changed');}
 return {schemaVersion:'14B.adaptive-historical-closure.1' as const,
  inputs:Object.fromEntries(preparedInputs.map(item=>[item.phase,{filename:item.filename,inputHash:item.dependency.plan.inputHash,contentHash:contentHash(item.bytes)}])),
  readbacks:Object.fromEntries(preparedReadbacks.map(item=>[item.phase,{filename:item.name,contentHash:contentHash(item.bytes)}])),
  externalBoundaryHash:releaseHash(options.externalDependencies),historicalGraphHash:releaseHash(options.historicalDependencies)};
}

/** Materialize only exact compact milestone roots needed by local auxiliary
 * reconstruction in a fresh continuation journal. This does not turn a
 * historical phase into a selected release phase or an AWS operation: the
 * complete historical graph and its compact external boundary are validated
 * first, the target journal must be empty, and every receipt is create-only. */
export function materializeAdaptiveHistoricalMilestoneRoots(options:{
 historicalDependencies:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
 externalDependencies:Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
 phases:readonly ReleasePhase[];targetJournalDirectory:string}){
 validateHistoricalGraph(options.historicalDependencies,options.externalDependencies);
 const phases=[...options.phases];assert(phases.length>0&&new Set(phases).size===phases.length,'empty or duplicate historical milestone roots');
 assert.deepEqual([...phases].sort((a,b)=>a.localeCompare(b)),phases,'historical milestone roots must be sorted');
 const target=resolve(options.targetJournalDirectory);mkdirSync(target,{recursive:true});const info=lstatSync(target);
 assert(info.isDirectory()&&!info.isSymbolicLink(),'historical milestone target is not a real directory');
 assert.deepEqual(readdirSync(target),[],'historical milestone target is not empty');
 const prepared=phases.map(phase=>{const dependency=options.historicalDependencies[phase];
  assert(dependency,'historical milestone root is not cryptographically linked: '+phase);validatePair(phase,dependency!);
  const receipt=compact(phase,dependency!);if(options.externalDependencies[phase])
   assert.deepEqual(options.externalDependencies[phase],receipt,'historical milestone external root changed: '+phase);
  return {phase,receipt,receiptHash:releaseHash(receipt),planHash:dependency!.completion.planHash};});
 const journal=new AdaptiveReleaseFileJournal(target);for(const item of prepared)journal.putExclusive(item.phase+'/complete',item.receipt);
 assert.deepEqual(readdirSync(target).sort(),prepared.map(item=>item.phase+'--complete.json').sort(),'unexpected historical milestone root set');
 for(const item of prepared)assert.deepEqual(journal.get(item.phase+'/complete'),item.receipt,'materialized historical milestone root changed');
 return {schemaVersion:'14B.adaptive-historical-milestone-roots.1' as const,
  roots:Object.fromEntries(prepared.map(item=>[item.phase,{receiptHash:item.receiptHash,planHash:item.planHash}])),
  externalBoundaryHash:releaseHash(options.externalDependencies),historicalGraphHash:releaseHash(options.historicalDependencies)};
}

export function materializeAdaptiveHistoricalInputBundle(options:{account:string;phase:ReleasePhase;dependency:HistoricalReleaseDependency;
  anchorPhase:ReleasePhase;anchor:HistoricalReleaseDependency;root:ExternalReleaseDependency;
  sourceInputDirectory:string;sourceEvidenceDirectory:string;targetInputDirectory:string;targetEvidenceDirectory:string}){
  assert.match(options.account,/^\d{12}$/);assert.notEqual(options.phase,options.anchorPhase);validatePair(options.phase,options.dependency);validatePair(options.anchorPhase,options.anchor);
  const dependencyCompact=compact(options.phase,options.dependency),anchorCompact=compact(options.anchorPhase,options.anchor);
  assert.deepEqual(options.anchor.adoptedDependencies?.[options.phase],dependencyCompact,'historical adopted predecessor changed');
  assert.equal(options.anchor.plan.dependencyReceipts[options.phase],releaseHash(dependencyCompact),'historical predecessor receipt changed');
  assert.deepEqual(options.root,anchorCompact,'historical root compact receipt changed');

  const sourceInputs=resolve(options.sourceInputDirectory),sourceEvidence=resolve(options.sourceEvidenceDirectory),
    targetInputs=resolve(options.targetInputDirectory),targetEvidence=resolve(options.targetEvidenceDirectory);
  for(const directory of [sourceInputs,sourceEvidence]){const info=lstatSync(directory);assert(info.isDirectory()&&!info.isSymbolicLink(),'historical source directory is not a real directory');}
  for(const directory of [targetInputs,targetEvidence]){mkdirSync(directory,{recursive:true});const info=lstatSync(directory);assert(info.isDirectory()&&!info.isSymbolicLink(),'historical target directory is not a real directory');assert.deepEqual(readdirSync(directory),[],'historical target directory is not empty');}

  const filename=`${options.phase}-${options.dependency.plan.inputHash.slice(7)}.json`,sourceInput=join(sourceInputs,filename),targetInput=join(targetInputs,filename);
  assert(existsSync(sourceInput),'historical input missing');const sourceInfo=lstatSync(sourceInput);assert(sourceInfo.isFile()&&!sourceInfo.isSymbolicLink(),'linked historical input refused');
  const sourceStore=new AdaptiveReleaseInputStore(sourceInputs),expectedInput=sourceStore.load(options.phase,options.dependency.plan.inputHash,options.account),sourceBytes=readFileSync(sourceInput);
  copyFileSync(sourceInput,targetInput,constants.COPYFILE_EXCL);assert.equal(contentHash(readFileSync(targetInput)),contentHash(sourceBytes),'historical input bytes changed during materialization');
  const targetStore=new AdaptiveReleaseInputStore(targetInputs),materializedInput=targetStore.load(options.phase,options.dependency.plan.inputHash,options.account);
  assert.deepEqual(materializedInput,expectedInput,'materialized historical input changed');assert.deepEqual(readdirSync(targetInputs),[filename],'unexpected materialized historical input set');

  const evidencePrefix=`${options.phase}-readback-`,evidenceNames=readdirSync(sourceEvidence).filter(name=>name.startsWith(evidencePrefix)&&name.endsWith('.json'));
  assert.equal(evidenceNames.length,1,'missing or ambiguous historical readback evidence');
  const evidenceName=evidenceNames[0],sourceReadback=join(sourceEvidence,evidenceName),targetReadback=join(targetEvidence,evidenceName),evidenceInfo=lstatSync(sourceReadback);
  assert(evidenceInfo.isFile()&&!evidenceInfo.isSymbolicLink(),'linked historical readback refused');
  const sourceJournal=new AdaptiveReleaseEvidenceJournal(sourceEvidence),expectedReadback=sourceJournal.loadPhaseReadback(options.phase,options.dependency.completion,options.account),sourceReadbackBytes=readFileSync(sourceReadback);
  copyFileSync(sourceReadback,targetReadback,constants.COPYFILE_EXCL);assert.equal(contentHash(readFileSync(targetReadback)),contentHash(sourceReadbackBytes),'historical readback bytes changed during materialization');
  const targetJournal=new AdaptiveReleaseEvidenceJournal(targetEvidence),materializedReadback=targetJournal.loadPhaseReadback(options.phase,options.dependency.completion,options.account);
  assert.deepEqual(materializedReadback,expectedReadback,'materialized historical readback changed');assert.deepEqual(readdirSync(targetEvidence),[evidenceName],'unexpected materialized historical evidence set');
  return {phase:options.phase,inputFilename:filename,inputHash:options.dependency.plan.inputHash,inputContentHash:contentHash(sourceBytes),
    readbackFilename:evidenceName,readbackContentHash:contentHash(sourceReadbackBytes),dependencyReceiptHash:releaseHash(dependencyCompact),rootReceiptHash:releaseHash(anchorCompact)};
}
