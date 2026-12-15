/** Bounded pilot execution shard. No AWS client, launch, accounting, callback or
 * acceptance authority. The trusted scientific host supplies materialized,
 * already accepted upstream inputs and publishes the returned immutable files. */
import assert from 'node:assert/strict';
import {lstat,mkdir,readFile,readdir,writeFile,realpath} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {runBoundedPilotShard,runBoundedProcess} from './scientific-worker.js';
import {requireScientificPilotTimingV2,type ScientificPilotTimingBindingV2} from './scientific-pilot-timing-v2.js';
import type {PilotStageRuntime} from './pilot-stage-handler.js';
import type {PilotCloudCapsule} from './pilot-cloud-stage-handler.js';

const hash=/^sha256:[a-f0-9]{64}$/;
const pythonLauncher=`import os,runpy,sys
os.environ.update(OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',CUDA_VISIBLE_DEVICES='')
sys.path.insert(0,sys.argv[1]);sys.argv=['execution_prepare',*sys.argv[2:]]
runpy.run_module('adaptive_rho.pilot.execution_prepare',run_name='__main__')`;
export function pilotExecutionHandler(runtime:PilotStageRuntime,shard:0|1,timing?:ScientificPilotTimingBindingV2){
 const r=Object.freeze({...runtime}),binding=timing===undefined?undefined:structuredClone(timing);
 const pilot=binding===undefined?undefined:requireScientificPilotTimingV2(binding);
 assert([0,1].includes(shard));
 for(const p of [r.python,r.pythonSource,r.dotnet,r.generatorDll])assert(isAbsolute(p));
 assert.match(r.generatorDllSha256,hash);assert(Number.isSafeInteger(r.timeoutMilliseconds)&&r.timeoutMilliseconds>=1&&r.timeoutMilliseconds<=(pilot?.workerSeconds??600)*1000);
 return async(workspace:string,signal:AbortSignal,configurationPath:string)=>{
  signal.throwIfAborted();const root=await realpath(workspace);assert(isAbsolute(root)&&!(await lstat(root)).isSymbolicLink());
  const info=await lstat(configurationPath);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=262144);
  const capsuleBytes=await readFile(configurationPath);let capsule:PilotCloudCapsule;
  try{const configuration=JSON.parse(capsuleBytes.toString('utf8'));assert.deepEqual(Object.keys(configuration).sort(),['capsule','schema_version','shard'].sort());
    assert.equal(configuration.schema_version,'pilot-execution-dispatch.1');assert.equal(configuration.shard,shard);capsule=configuration.capsule;}
  catch{throw Error('invalid pilot execution capsule');}
  if(pilot){
   assert.equal(capsule.experiment_id,pilot.campaign);
   assert.equal((capsule.profile as any).unit_deadline_seconds,pilot.unitSeconds);
  }
  assert.equal(capsule.schema_version,'pilot-cloud-capsule.1');assert.match(capsule.profile_hash,hash);
  assert.equal(capsule.compiled_settings.profile_hash,capsule.profile_hash);assert.equal((capsule.profile as any).maximum_task_starts,8);
  assert.equal((capsule.compiled_settings.execution as any).shard_count,2);assert.equal((capsule.compiled_settings.execution as any).maximum_units,88);
  const started=performance.now(),remaining=()=>{signal.throwIfAborted();const n=Math.floor(r.timeoutMilliseconds-(performance.now()-started));assert(n>0,'pilot execution deadline exhausted');return n;};
  const profile=join(root,'pilot-execution-profile.json');await writeFile(profile,JSON.stringify(capsule.profile),{flag:'wx',mode:0o400});
  await runBoundedProcess({executable:r.python,args:['-I','-c',pythonLauncher,r.pythonSource,'--workspace',root,'--profile',profile,'--experiment-id',capsule.experiment_id],
    cwd:root,signal,timeoutMilliseconds:Math.min(remaining(),600_000,
      pilot ? pilot.workerPreparationAndPublicationSeconds*1000 : 600_000)});
  assert.equal(contentHash(await readFile(r.generatorDll)),r.generatorDllSha256);
  const output=join(root,'artifacts','pilot-execution'),plan=join(output,'shards',`shard-${shard}.json`);
  const solver={executable:r.dotnet,args:[r.generatorDll,'run-pilot-shard',plan,'--workspace',root,'--shard',String(shard)],
    cwd:root,signal,timeoutMilliseconds:remaining()};
  if(binding)await runBoundedPilotShard(solver,binding,capsule.experiment_id);
  else await runBoundedProcess(solver);
  const resultPath=join(output,'shards',`pilot-shard-${shard}-results.json`),resultBytes=await readFile(resultPath),rows=JSON.parse(resultBytes.toString('utf8'));
  assert(Array.isArray(rows)&&rows.length===44&&new Set(rows.map((x:any)=>x.unit_id)).size===44);
  const manifest={schema_version:'pilot-execution-shard-manifest.1',stage:'execution',experiment_id:capsule.experiment_id,
    profile_hash:capsule.profile_hash,shard,unit_count:rows.length,result_sha256:contentHash(resultBytes),complete:true,host_acceptance_required:true};
  await writeFile(join(output,'manifest.json'),JSON.stringify(manifest),{flag:'wx',mode:0o400});
  const files:{path:string;bytes:number;sha256:string}[]=[];let total=0;
  async function collect(dir:string,prefix=''):Promise<void>{
   signal.throwIfAborted();const stat=await lstat(dir);assert(stat.isDirectory()&&!stat.isSymbolicLink());
   for(const name of (await readdir(dir)).sort()){assert.match(name,/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/);const path=join(dir,name),entry=await lstat(path);assert(!entry.isSymbolicLink());
    if(entry.isDirectory()){await collect(path,prefix+name+'/');continue;}assert(entry.isFile()&&files.length<4096&&(total+=entry.size)<=128*1024*1024);
    const bytes=await readFile(path);files.push({path:prefix+name,bytes:bytes.length,sha256:contentHash(bytes)});}
  }
  await collect(output);remaining();
  const receipt={schema_version:'pilot-execution-receipt.1',stage:'execution',experiment_id:capsule.experiment_id,
    profile_hash:capsule.profile_hash,shard,outputs:Object.fromEntries(files.map(f=>[f.path,f.sha256])),host_acceptance_required:true};
  const receiptBytes=Buffer.from(JSON.stringify(receipt));
  return {directory:output,files,receipt,receiptBytes,receiptSha256:contentHash(receiptBytes),accepted:false as const};
 };
}
