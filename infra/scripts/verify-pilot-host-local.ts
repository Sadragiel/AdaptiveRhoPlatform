/** Actual local calibration through the production subprocess adapter. No AWS.
 * Usage: tsx scripts/verify-pilot-host-local.ts <python> <dotnet> <new-output-dir> */
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {runBoundedProcess} from '../lib/scientific-worker.js';
import {pilotStageHandler,type PilotStageBinding} from '../lib/pilot-stage-handler.js';
async function main(){
const [pythonArg,dotnetArg,argument]=process.argv.slice(2);assert(pythonArg&&dotnetArg&&argument);
const python=resolve(pythonArg),dotnet=resolve(dotnetArg);
const project=resolve('..'),output=resolve(argument),inside=relative(join(project,'artifacts'),output);
assert(inside&&!inside.startsWith('..')&&!isAbsolute(inside));
await mkdir(output);await mkdir(join(output,'artifacts','pilot'),{recursive:true});
const source=join(project,'python'),dll=join(project,'src','AdaptiveRho.Cli','bin','Debug','net8.0','AdaptiveRho.Cli.dll');
const code=`import sys,json
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot.rehearsal import exclusive
from adaptive_rho.analysis.profile import profile_hash
p=json.loads(Path(sys.argv[2]).read_text())
if p['data_role']!='calibration' or p['context_count']!=20 or p['epochs']!=2: raise ValueError('calibration only')
root=Path(sys.argv[3])/'artifacts/pilot'
c=compile_settings(p,'artifacts/pilot','host-calibration')
exclusive(root/'profile.json',p)
exclusive(root/'profile-binding.json',{'hash':profile_hash(p)})
for stage in ['generation','evaluation','training']: exclusive(root/(stage+'-settings.json'),c[stage])
for r,s in c['selections'].items(): exclusive(root/('selection-r'+r+'-settings.json'),s)`;
const signal=new AbortController().signal;
await runBoundedProcess({executable:python,args:['-I','-c',code,source,join(project,'configs','pilot','local-calibration-profile-v1.json'),output],cwd:output,timeoutMilliseconds:30000,signal});
const pilot=join(output,'artifacts','pilot');
const runtime={python,pythonSource:source,dotnet,generatorDll:dll,generatorDllSha256:contentHash(await readFile(dll)),timeoutMilliseconds:180000};
const profileBytesSha256=contentHash(await readFile(join(pilot,'profile.json')));
const profileHash=JSON.parse(await readFile(join(pilot,'profile-binding.json'),'utf8')).hash;
for(const stage of ['generation','evaluation','training','selection-r8'] as const){
  const binding:PilotStageBinding={stage,experimentId:'host-calibration',profileBytesSha256,profileHash,settingsSha256:contentHash(await readFile(join(pilot,stage+'-settings.json')))};
  const result=await pilotStageHandler(runtime,binding)(output,signal);
  console.log(JSON.stringify({stage,files:result.files.length,receiptSha256:result.receiptSha256,accepted:result.accepted}));
}
console.log('PASS: actual local pilot stage adapter; no cloud admission or execution acceptance');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
