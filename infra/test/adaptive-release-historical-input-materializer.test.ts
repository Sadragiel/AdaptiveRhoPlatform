import test from 'node:test';import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {materializeAdaptiveHistoricalClosure,materializeAdaptiveHistoricalInputBundle,materializeAdaptiveHistoricalMilestoneRoots} from '../scripts/support/adaptive-release-historical-input-materializer.js';

const root=resolve(__dirname,'../..'),proposal=join(root,'artifacts/pre-pilot/adaptive-release-execution-cutover-continuation-proposal-cdebcd30-e848-407c-863f-fc86cff57f67');
function fixture(){
 const packet=JSON.parse(readFileSync(join(proposal,'packet.json'),'utf8')),source=join(root,packet.directories.journal,'..'),target=mkdtempSync(join(tmpdir(),'adaptive-historical-input-')),
  controller=packet.run.historicalDependencies['controller-binding'],launch=packet.run.historicalDependencies['launch-binding'],rootReceipt=packet.run.externalDependencies['launch-binding'];
 return {packet,source,target,controller,launch,rootReceipt,run:(overrides:any={})=>materializeAdaptiveHistoricalInputBundle({account:packet.account,phase:'controller-binding',dependency:controller,
  anchorPhase:'launch-binding',anchor:launch,root:rootReceipt,sourceInputDirectory:join(source,'inputs'),sourceEvidenceDirectory:join(source,'evidence'),
  targetInputDirectory:join(target,'inputs'),targetEvidenceDirectory:join(target,'evidence'),...overrides})};
}
test('materializes exact historical controller input and readback into an empty continuation store',()=>{
 const f=fixture(),receipt=f.run(),inputs=readdirSync(join(f.target,'inputs')),evidence=readdirSync(join(f.target,'evidence'));
 assert.equal(receipt.inputHash,f.controller.plan.inputHash);assert.deepEqual(inputs,[receipt.inputFilename]);assert.deepEqual(evidence,[receipt.readbackFilename]);
 assert.deepEqual(readFileSync(join(f.target,'inputs',receipt.inputFilename)),readFileSync(join(f.source,'inputs',receipt.inputFilename)));
 assert.deepEqual(readFileSync(join(f.target,'evidence',receipt.readbackFilename)),readFileSync(join(f.source,'evidence',receipt.readbackFilename)));
});
test('rejects missing, changed, ambiguous or surplus historical material before adoption',()=>{
 {
  const f=fixture();assert.throws(()=>f.run({sourceInputDirectory:join(f.target,'missing')}));
 }
 {
  const f=fixture(),source=join(f.target,'source-inputs');mkdirSync(source);const name=`controller-binding-${f.controller.plan.inputHash.slice(7)}.json`;
  copyFileSync(join(f.source,'inputs',name),join(source,name));writeFileSync(join(source,name),readFileSync(join(source,name),'utf8').replace('"schemaVersion"','"changed"'));
  assert.throws(()=>f.run({sourceInputDirectory:source}));
 }
 {
  const f=fixture(),source=join(f.target,'source-evidence');mkdirSync(source);const name=readdirSync(join(f.source,'evidence')).find((value:string)=>value.startsWith('controller-binding-readback-'))!;
  copyFileSync(join(f.source,'evidence',name),join(source,name));copyFileSync(join(f.source,'evidence',name),join(source,name.replace('.json','-duplicate.json')));
  assert.throws(()=>f.run({sourceEvidenceDirectory:source}),/ambiguous/);
 }
 {
  const f=fixture(),target=join(f.target,'inputs');mkdirSync(target);writeFileSync(join(target,'surplus.json'),'{}\n');assert.throws(()=>f.run({targetInputDirectory:target}),/not empty/);
 }
});
test('rejects changed historical plan/completion or compact receipt chains',()=>{
 {const f=fixture(),dependency=structuredClone(f.controller);dependency.completion.planHash='sha256:'+'0'.repeat(64);assert.throws(()=>f.run({dependency}),/plan\/completion/);}
 {const f=fixture(),anchor=structuredClone(f.launch);anchor.adoptedDependencies['controller-binding'].readbackHash='sha256:'+'0'.repeat(64);assert.throws(()=>f.run({anchor}),/adopted predecessor/);}
 {const f=fixture(),rootReceipt=structuredClone(f.rootReceipt);rootReceipt.readbackHash='sha256:'+'0'.repeat(64);assert.throws(()=>f.run({root:rootReceipt}),/root compact/);}
});

const closureInputs=['controller-binding','registered-upstream-hosts','upstream-iam'] as const,
 closureReadbacks=['disabled-hosts','controller-binding','launch-binding'] as const;
test('materializes the complete exact execution-cutover historical closure',()=>{
 const f=fixture(),receipt=materializeAdaptiveHistoricalClosure({account:f.packet.account,historicalDependencies:f.packet.run.historicalDependencies,
  externalDependencies:f.packet.run.externalDependencies,inputPhases:closureInputs,readbackPhases:closureReadbacks,
  sourceInputDirectory:join(f.source,'inputs'),sourceEvidenceDirectory:join(f.source,'evidence'),targetInputDirectory:join(f.target,'inputs'),targetEvidenceDirectory:join(f.target,'evidence')});
 assert.deepEqual(Object.keys(receipt.inputs).sort(),[...closureInputs].sort());assert.deepEqual(Object.keys(receipt.readbacks).sort(),[...closureReadbacks].sort());
 assert.deepEqual(readdirSync(join(f.target,'inputs')).sort(),Object.values(receipt.inputs).map((x:any)=>x.filename).sort());
 assert.deepEqual(readdirSync(join(f.target,'evidence')).sort(),Object.values(receipt.readbacks).map((x:any)=>x.filename).sort());
});
test('complete closure rejects missing, ambiguous, surplus and unlinked material before copying',()=>{
 const invoke=(f:ReturnType<typeof fixture>,overrides:any={})=>materializeAdaptiveHistoricalClosure({account:f.packet.account,
  historicalDependencies:f.packet.run.historicalDependencies,externalDependencies:f.packet.run.externalDependencies,
  inputPhases:closureInputs,readbackPhases:closureReadbacks,sourceInputDirectory:join(f.source,'inputs'),sourceEvidenceDirectory:join(f.source,'evidence'),
  targetInputDirectory:join(f.target,'inputs'),targetEvidenceDirectory:join(f.target,'evidence'),...overrides});
 {const f=fixture(),inputs=join(f.target,'source-inputs');mkdirSync(inputs);for(const name of readdirSync(join(f.source,'inputs')).filter((x:string)=>!x.startsWith('upstream-iam-')))copyFileSync(join(f.source,'inputs',name),join(inputs,name));
  assert.throws(()=>invoke(f,{sourceInputDirectory:inputs}),/historical input missing/);assert.deepEqual(readdirSync(join(f.target,'inputs')),[]);}
 {const f=fixture(),evidence=join(f.target,'source-evidence');mkdirSync(evidence);for(const name of readdirSync(join(f.source,'evidence')))copyFileSync(join(f.source,'evidence',name),join(evidence,name));
  const name=readdirSync(evidence).find((x:string)=>x.startsWith('controller-binding-readback-'))!;copyFileSync(join(evidence,name),join(evidence,name.replace('.json','-duplicate.json')));
  assert.throws(()=>invoke(f,{sourceEvidenceDirectory:evidence}),/ambiguous/);assert.deepEqual(readdirSync(join(f.target,'inputs')),[]);}
 {const f=fixture(),target=join(f.target,'inputs');mkdirSync(target);writeFileSync(join(target,'surplus.json'),'{}\n');assert.throws(()=>invoke(f,{targetInputDirectory:target}),/not empty/);}
 {const f=fixture(),historical=structuredClone(f.packet.run.historicalDependencies);delete historical['upstream-iam'];assert.throws(()=>invoke(f,{historicalDependencies:historical}),/predecessor missing|exact external ancestry/);}
});

const postExecutionProposal=join(root,'artifacts/pre-pilot/adaptive-post-execution-cutover-continuation-proposal-ff840e8d-cf50-4b5b-960f-ab5fd576dbd2');
function milestoneFixture(){const packet=JSON.parse(readFileSync(join(postExecutionProposal,'packet.json'),'utf8')),
 target=mkdtempSync(join(tmpdir(),'adaptive-historical-roots-')),phases=['controller-binding','execution-cutover','upstream-iam'] as const;
 return {packet,target,phases,run:(overrides:any={})=>materializeAdaptiveHistoricalMilestoneRoots({historicalDependencies:packet.run.historicalDependencies,
  externalDependencies:packet.run.externalDependencies,phases,targetJournalDirectory:target,...overrides})};}
test('materializes exact compact controller, execution and upstream milestone roots',()=>{const f=milestoneFixture(),result=f.run();
 assert.deepEqual(Object.keys(result.roots).sort(),[...f.phases].sort());assert.deepEqual(readdirSync(f.target).sort(),f.phases.map(x=>x+'--complete.json').sort());
 for(const phase of f.phases){const value=JSON.parse(readFileSync(join(f.target,phase+'--complete.json'),'utf8')),historical=f.packet.run.historicalDependencies[phase];
  assert.equal(value.phase,phase);assert.equal(value.installedTemplateHash,historical.completion.templateHash);assert.equal(value.approvalEvidenceHash,historical.completion.planHash);}
});
test('historical milestone root materialization rejects duplicate, surplus, changed and unlinked state',()=>{
 {const f=milestoneFixture();assert.throws(()=>f.run({phases:['controller-binding','controller-binding']}),/duplicate/);}
 {const f=milestoneFixture();writeFileSync(join(f.target,'surplus.json'),'{}\n');assert.throws(()=>f.run(),/not empty/);}
 {const f=milestoneFixture(),external=structuredClone(f.packet.run.externalDependencies);external['execution-cutover'].readbackHash='sha256:'+'0'.repeat(64);
  assert.throws(()=>f.run({externalDependencies:external}),/external boundary changed/);}
 {const f=milestoneFixture(),historical=structuredClone(f.packet.run.historicalDependencies);delete historical['controller-binding'];
  assert.throws(()=>f.run({historicalDependencies:historical}),/predecessor missing|exact external ancestry/);}
});
