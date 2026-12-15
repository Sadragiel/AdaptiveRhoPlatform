/** Actual four-stage local rehearsal through the cloud-host bridge. No AWS. */
import assert from 'node:assert/strict';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {runBoundedProcess} from '../lib/scientific-worker.js';
import {pilotCloudStageHandler,type PilotCloudCapsule} from '../lib/pilot-cloud-stage-handler.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

async function main(){
  const [pythonArg,dotnetArg,outputArg]=process.argv.slice(2);assert(pythonArg&&dotnetArg&&outputArg);
  const python=resolve(pythonArg),dotnet=resolve(dotnetArg),project=resolve('..'),output=resolve(outputArg);
  const inside=relative(join(project,'artifacts'),output);assert(inside&&!inside.startsWith('..')&&!isAbsolute(inside));
  await mkdir(output);const profilePath=join(project,'configs','pilot','local-calibration-profile-v1.json');
  const capsulePath=join(output,'capsule.json'),source=join(project,'python');
  // The bounded process intentionally discards stdout, so invoke the same
  // deterministic compiler via a tiny output file inside this fresh root.
  const writeCode=`import json,sys\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nfrom adaptive_rho.analysis.profile import profile_hash\nfrom adaptive_rho.pilot.settings import compile_settings\np=json.loads(Path(sys.argv[2]).read_text())\nc={'schema_version':'pilot-cloud-capsule.1','experiment_id':'cloud-bridge-calibration','profile':p,'profile_hash':profile_hash(p),'compiled_settings':compile_settings(p,'artifacts/pilot','cloud-bridge-calibration')}\nPath(sys.argv[3]).write_text(json.dumps(c,separators=(',',':')))\n`;
  await runBoundedProcess({executable:python,args:['-I','-c',writeCode,source,profilePath,capsulePath],cwd:output,timeoutMilliseconds:30000,signal:new AbortController().signal});
  const capsule=JSON.parse(await readFile(capsulePath,'utf8')) as PilotCloudCapsule;
  const dll=join(project,'src','AdaptiveRho.Cli','bin','Debug','net8.0','AdaptiveRho.Cli.dll');
  const runtime={python,pythonSource:source,dotnet,generatorDll:dll,generatorDllSha256:contentHash(await readFile(dll)),timeoutMilliseconds:180000};
  const published=new Map<string,string>();
  for(const stage of ['generation','evaluation','training','selection'] as const){
    const root=join(output,stage);await mkdir(join(root,'artifacts'),{recursive:true});
    for(const ancestor of ['generation','evaluation','training'] as const){
      if(!published.has(ancestor))continue;
      await cp(published.get(ancestor)!,join(root,'artifacts',ancestor),{recursive:true,errorOnExist:true,force:false});
    }
    const configuration=join(root,'capsule.json');await writeFile(configuration,JSON.stringify(capsule),{flag:'wx'});
    const result=await pilotCloudStageHandler(runtime,stage)(root,new AbortController().signal,configuration);
    assert.equal(result.accepted,false);assert.equal(result.cloudAcceptanceRequired,true);
    published.set(stage,result.directory);
    console.log(JSON.stringify({stage,files:result.files.length,receiptSha256:result.receiptSha256,accepted:result.accepted}));
  }
  console.log('PASS: local cloud-host bridge generation/evaluation/training/selection; AWS calls 0');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
