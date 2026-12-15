/** Bounded pilot reduction. No AWS, launch, billing, callback, or acceptance authority. */
import assert from 'node:assert/strict';
import {lstat,readFile,readdir,realpath} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {runBoundedProcess} from './scientific-worker.js';
import {assertPilotReductionCostV2} from './pilot-commissioning-cost-v2.js';
import type {PilotStageRuntime} from './pilot-stage-handler.js';

const hash=/^sha256:[a-f0-9]{64}$/;
const launcher=`import os,runpy,sys
os.environ.update(OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',CUDA_VISIBLE_DEVICES='')
sys.path.insert(0,sys.argv[1]);sys.argv=['cloud_reduction',*sys.argv[2:]]
runpy.run_module('adaptive_rho.pilot.cloud_reduction',run_name='__main__')`;

export function pilotReductionHandler(runtime:PilotStageRuntime){
 const r=Object.freeze({...runtime});
 for(const p of [r.python,r.pythonSource])assert(isAbsolute(p));
 assert(Number.isSafeInteger(r.timeoutMilliseconds)&&r.timeoutMilliseconds>=1&&r.timeoutMilliseconds<=600000);
 return async(workspace:string,signal:AbortSignal,configurationPath:string)=>{
  signal.throwIfAborted();const root=await realpath(workspace);assert(isAbsolute(root)&&!(await lstat(root)).isSymbolicLink());
  const info=await lstat(configurationPath);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=262144);
  const configBytes=await readFile(configurationPath);let config:any;
  try{config=JSON.parse(configBytes.toString('utf8'));assert.equal(config.schema_version,'pilot-reduction-dispatch.1');
   assert.equal(config.capsule?.schema_version,'pilot-cloud-capsule.1');assert.match(config.capsule.profile_hash,hash);
   if(config.cost_estimate?.schema_version==='pilot-cost-estimate.2')
    assertPilotReductionCostV2(config.cost_estimate,config.capsule.experiment_id,config.capsule.profile_hash);
   else{
    assert.equal(config.cost_estimate?.schema_version,'pilot-cost-estimate.1');assert.equal(config.cost_estimate.billing_verified,false);
    assert(Number.isSafeInteger(config.cost_estimate.pilot_reservation_micro_usd)&&config.cost_estimate.pilot_reservation_micro_usd<=1_000_000);
   }}
  catch{throw Error('invalid pilot reduction configuration');}
  await runBoundedProcess({executable:r.python,args:['-I','-c',launcher,r.pythonSource,'--workspace',root,'--configuration',configurationPath],
   cwd:root,signal,timeoutMilliseconds:r.timeoutMilliseconds});
  assert.equal(contentHash(await readFile(configurationPath)),contentHash(configBytes));
  const output=join(root,'artifacts','reduction'),files:{path:string;bytes:number;sha256:string}[]=[];let total=0;
  async function collect(dir:string,prefix=''):Promise<void>{const stat=await lstat(dir);assert(stat.isDirectory()&&!stat.isSymbolicLink());
   for(const name of (await readdir(dir)).sort()){signal.throwIfAborted();assert.match(name,/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/);const path=join(dir,name),entry=await lstat(path);assert(!entry.isSymbolicLink());
    if(entry.isDirectory()){await collect(path,prefix+name+'/');continue;}assert(entry.isFile()&&files.length<64&&(total+=entry.size)<=16*1024*1024);const bytes=await readFile(path);files.push({path:prefix+name,bytes:bytes.length,sha256:contentHash(bytes)});}}
  await collect(output);for(const name of ['manifest.json','report.json'])assert(files.some(f=>f.path===name));
  const manifest=JSON.parse((await readFile(join(output,'manifest.json'))).toString('utf8'));
  assert.equal(manifest.schema_version,'pilot-result-manifest.1');assert.equal(manifest.primary_units,80);assert.equal(manifest.ablation_units,8);assert.equal(manifest.acceptance_required,true);
  const receipt={schema_version:'pilot-reduction-receipt.1',stage:'reduction',experiment_id:config.capsule.experiment_id,
   profile_hash:config.capsule.profile_hash,outputs:Object.fromEntries(files.map(f=>[f.path,f.sha256])),host_acceptance_required:true};
  const receiptBytes=Buffer.from(JSON.stringify(receipt));
  return {directory:output,files,receipt,receiptBytes,receiptSha256:contentHash(receiptBytes),accepted:false as const};
 };
}
