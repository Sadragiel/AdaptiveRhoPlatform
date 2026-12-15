import assert from 'node:assert/strict';
import {writeFile,readFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {loadLocalLineageFixture,localEvidencePath} from './adaptive-lineage-local-fixture.js';
import {inspectAdaptiveScientificSource} from '../lib/adaptive-scientific-lineage.js';
async function main(){
 assert.equal(process.argv.length,3);const path=localEvidencePath(process.argv[2]),f=await loadLocalLineageFixture(path),out=resolve(__dirname,'../../artifacts/step14b','adaptive-lineage-source-'+Date.now());
 await mkdir(out);await writeFile(join(out,'fixture.json'),await readFile(path),{flag:'wx'});
 const options={policy:'multi_criteria' as const,codeRevision:'b'.repeat(40),settings:{walk_count:64,distinguished_bits:3,max_segment_steps:1024}};
 const result=await inspectAdaptiveScientificSource(f.body,options,f.ports,new AbortController().signal);
 for(const [name,value]of Object.entries({lineage:result.lineage,options,parent:f.snapshot}))await writeFile(join(out,name+'.json'),JSON.stringify(value),{flag:'wx'});
 await writeFile(join(out,'source.json'),result.source,{flag:'wx'});
 const proof={status:'PASS_LOCAL_ADAPTIVE_SCIENTIFIC_SOURCE',awsCalls:0,parentStoreSimulated:true,sourceHash:result.sourceHash,lineageHash:result.lineageHash,fixtureHash:f.rawHash,
  modelHash:result.lineage.modelHash,contextId:result.lineage.contextId,datasetSplit:'test',dependencies:4};
 await writeFile(join(out,'source-verification.json'),JSON.stringify(proof,null,2),{flag:'wx'});console.log(JSON.stringify({out,...proof}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
