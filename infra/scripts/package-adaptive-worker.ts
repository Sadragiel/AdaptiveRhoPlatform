/** Local unique build context only. No image push, deployment, IAM or AWS calls. */
import {mkdir,readFile,readdir,writeFile,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {contentHash} from '../lib/cloud-worker-contract.js';
async function main(){
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b','adaptive-worker-package-'+randomUUID().replaceAll('-',''));
 await mkdir(out,{recursive:false});
 await new Promise<void>((ok,fail)=>{const p=spawn('dotnet',['publish',join(root,'src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj'),
  '--configuration','Release','--no-restore','--output',join(out,'worker'),'-p:DebugType=None','-p:DebugSymbols=false'],{cwd:root,shell:false,windowsHide:true,stdio:'inherit'});
  p.once('error',fail);p.once('close',code=>code===0?ok():fail(Error('adaptive worker publish failed')));});
 const pins:Record<string,string>={};
 for(const n of(await readdir(join(out,'worker'))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(out,'worker',n)));
 await writeFile(join(out,'runtime.json'),JSON.stringify({schemaVersion:'14B.adaptive-worker-runtime.1',pins}),{flag:'wx'});
 await build({entryPoints:[join(root,'infra/bin/adaptive-worker.ts')],outfile:join(out,'worker.cjs'),bundle:true,platform:'node',target:'node22',format:'cjs',legalComments:'none'});
 await copyFile(join(root,'containers/Dockerfile.adaptive-worker'),join(out,'Dockerfile'));
 const hashes:Record<string,string>={};for(const name of ['worker.cjs','runtime.json','Dockerfile'])hashes[name]=contentHash(await readFile(join(out,name)));
 await writeFile(join(out,'package.json'),JSON.stringify({schemaVersion:'14B.adaptive-local-package.1',cloud:false,pins,hashes},null,2),{flag:'wx'});
 console.log(JSON.stringify({out,cloud:false,hashes,runtimeFiles:Object.keys(pins).length}));
}
main().catch(()=>{console.error('ADAPTIVE_LOCAL_PACKAGING_FAILED');process.exitCode=1;});
