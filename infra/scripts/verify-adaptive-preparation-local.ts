/** Local unfunded preparation QA. No AWS clients, funding or session persistence. */
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareAdaptiveScientificCampaign} from '../lib/adaptive-scientific-preparation.js';
import {loadLocalLineageFixture,localEvidencePath} from './adaptive-lineage-local-fixture.js';
import {preparationFixture} from '../test/fixtures/adaptive-preparation.js';
async function main(){
 assert.equal(process.argv.length,3);const path=localEvidencePath(process.argv[2]),f=await loadLocalLineageFixture(path),unit=await preparationFixture(),now=Math.floor(Date.now()/1000);
 const options={policy:'multi_criteria' as const,codeRevision:'b'.repeat(40),settings:{walk_count:64,distinguished_bits:3,max_segment_steps:1024}};
 unit.spec.deadline=now+1000;unit.spec.runtime.codeRevision=options.codeRevision;unit.spec.campaign='adaptive-preparation-'+now;
 const result=await prepareAdaptiveScientificCampaign(f.body,options,unit.spec,f.ports,unit.processor,new AbortController().signal),root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b','adaptive-preparation-local-'+Date.now());
 await mkdir(out);for(const [name,raw]of Object.entries({...result.artifacts,'preparation.json':result.manifest,'specification.json':JSON.stringify(unit.spec),'options.json':JSON.stringify(options),
  'parent.json':JSON.stringify(f.snapshot)}))await writeFile(join(out,name),raw,{flag:'wx'});
 await writeFile(join(out,'fixture.json'),await readFile(path),{flag:'wx'});
 const sourcePins:Record<string,string>={};for(const n of ['infra/lib/adaptive-scientific-preparation.ts','infra/lib/adaptive-scientific-lineage.ts',
  'infra/lib/adaptive-controller-scope.ts','infra/lib/adaptive-controller-workflow.ts','infra/lib/adaptive-gateway-host.ts','infra/lib/adaptive-watchdog-host.ts',
  'infra/scripts/verify-adaptive-preparation-local.ts'])sourcePins[n]=contentHash(await readFile(join(root,n)));
 const proof={status:'PASS_LOCAL_UNFUNDED_ADAPTIVE_PREPARATION',awsCalls:0,actualController:true,cloudIdentityPriceAndParentSimulated:true,funded:false,launchAuthorized:false,
  controllerPins:unit.pins,sourcePins,fixtureHash:f.rawHash,preparationHash:contentHash(Buffer.from(result.manifest)),artifactCount:Object.keys(result.artifacts).length};
 await writeFile(join(out,'verification.json'),JSON.stringify(proof,null,2),{flag:'wx'});console.log(JSON.stringify({out,...proof}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
