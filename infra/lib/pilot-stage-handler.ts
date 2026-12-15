/** Pilot-only mathematical subprocess boundary. No admission, publication or AWS
 * authority. The campaign host must supply immutable profile/settings bindings. */
import assert from 'node:assert/strict';
import {lstat, readFile, readdir, realpath} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {runBoundedProcess} from './scientific-worker.js';

export interface PilotStageRuntime {
  python:string; pythonSource:string; dotnet:string; generatorDll:string;
  generatorDllSha256:string; timeoutMilliseconds:number;
}
export interface PilotStageBinding {
  stage:'generation'|'evaluation'|'training'|'selection-r8'|'selection-r16';
  experimentId:string; profileBytesSha256:string; profileHash:string; settingsSha256:string;
}
const launcher=`import os,sys,json
os.environ.update(OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',CUDA_VISIBLE_DEVICES='')
sys.path.insert(0,sys.argv[1])
from pathlib import Path
from adaptive_rho.pilot.stages import run
from adaptive_rho.pilot.settings import compile_settings
profile=json.loads(Path(sys.argv[3]).read_text())
compiled=compile_settings(profile,'artifacts/pilot',sys.argv[5])
if compiled['profile_hash'] != sys.argv[4]: raise ValueError('profile binding mismatch')
stage=sys.argv[6]
settings=compiled['selections'][stage.removeprefix('selection-r')] if stage.startswith('selection-r') else compiled[stage]
if json.loads((Path(sys.argv[2])/'artifacts/pilot'/(stage+'-settings.json')).read_text()) != settings: raise ValueError('settings binding mismatch')
if sys.argv[7]=='execute': run(Path(sys.argv[2]),profile,sys.argv[4],sys.argv[5],stage)`;
const digest=(s:string)=>assert.match(s,/^sha256:[a-f0-9]{64}$/);
export function pilotStageHandler(runtime:PilotStageRuntime,binding:PilotStageBinding){
  const r=Object.freeze({...runtime}),b=Object.freeze({...binding});
  for(const p of [r.python,r.pythonSource,r.dotnet,r.generatorDll])assert(isAbsolute(p));
  for(const h of [r.generatorDllSha256,b.profileBytesSha256,b.profileHash,b.settingsSha256])digest(h);
  assert(Number.isSafeInteger(r.timeoutMilliseconds)&&r.timeoutMilliseconds>=1&&r.timeoutMilliseconds<=600000);
  assert.match(b.experimentId,/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  assert(['generation','evaluation','training','selection-r8','selection-r16'].includes(b.stage));
  return async(workspace:string,signal:AbortSignal)=>{
    signal.throwIfAborted();
    assert(isAbsolute(workspace)&&!(await lstat(workspace)).isSymbolicLink());
    const root=await realpath(workspace),artifacts=join(root,'artifacts'),pilot=join(artifacts,'pilot');
    for(const p of [artifacts,pilot])assert((await lstat(p)).isDirectory()&&!(await lstat(p)).isSymbolicLink());
    const profile=join(pilot,'profile.json'),settings=join(pilot,b.stage+'-settings.json');
    async function pinned(path:string,hash:string){
      const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=262144);
      const bytes=await readFile(path);assert.equal(contentHash(bytes),hash);return bytes;
    }
    await pinned(profile,b.profileBytesSha256);
    const configuration=JSON.parse((await pinned(settings,b.settingsSha256)).toString('utf8'));
    assert.equal(configuration.experiment_id,b.experimentId);
    const outputName=b.stage==='evaluation'?'labels':b.stage==='training'?'model':b.stage;
    assert.equal(configuration.output_root,'artifacts/pilot/'+outputName);
    const started=performance.now();
    const remaining=()=>{signal.throwIfAborted();const value=Math.floor(r.timeoutMilliseconds-(performance.now()-started));assert(value>0,'pilot stage deadline exhausted');return value;};
    const python=async(mode:'preflight'|'execute')=>runBoundedProcess({executable:r.python,args:['-I','-c',launcher,r.pythonSource,root,profile,b.profileHash,b.experimentId,b.stage,mode],cwd:root,signal,timeoutMilliseconds:remaining()});
    await python('preflight');
    if(b.stage==='generation'){
      assert.equal(contentHash(await readFile(r.generatorDll)),r.generatorDllSha256);
      await runBoundedProcess({executable:r.dotnet,args:[r.generatorDll,'generate-pilot-worker',settings,'--workspace',root,'--settings-sha256',b.settingsSha256],cwd:root,signal,timeoutMilliseconds:remaining()});
    }
    await python('execute');
    await pinned(profile,b.profileBytesSha256);await pinned(settings,b.settingsSha256);
    const output=join(pilot,outputName),files:{path:string;bytes:number;sha256:string}[]=[];let total=0;
    async function collect(dir:string,prefix=''):Promise<void>{
      signal.throwIfAborted();const info=await lstat(dir);assert(info.isDirectory()&&!info.isSymbolicLink());
      for(const name of (await readdir(dir)).sort()){
        assert.match(name,/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/);assert(!name.endsWith('.'));
        const path=join(dir,name),stat=await lstat(path);assert(!stat.isSymbolicLink());
        if(stat.isDirectory()){await collect(path,prefix+name+'/');continue;}
        assert(stat.isFile()&&files.length<4096&&(total+=stat.size)<=128*1024*1024);
        const bytes=await readFile(path);assert.equal(bytes.length,stat.size);
        files.push({path:prefix+name,bytes:bytes.length,sha256:contentHash(bytes)});
      }
    }
    await collect(output);
    const receiptPath=join(pilot,b.stage+'-receipt.json'),info=await lstat(receiptPath);
    assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=2*1024*1024);
    const receiptBytes=await readFile(receiptPath),receipt=JSON.parse(receiptBytes.toString('utf8'));
    assert.equal(receipt.schema_version,'pilot-stage-receipt.1');assert.equal(receipt.stage,b.stage);
    assert.equal(receipt.profile_hash,b.profileHash);assert.equal(receipt.settings_sha256,b.settingsSha256);
    assert.equal(receipt.host_acceptance_required,true);
    assert.deepEqual(receipt.outputs,Object.fromEntries(files.map(f=>[f.path,f.sha256])));
    remaining();
    return {directory:output,files,receipt,receiptBytes:Buffer.from(receiptBytes),receiptSha256:contentHash(receiptBytes),accepted:false as const};
  };
}
