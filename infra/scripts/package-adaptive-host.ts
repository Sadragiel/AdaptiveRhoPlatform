/** Unique local artifact directory, no registry/deployment/account calls. */
import {mkdir,readFile,readdir,writeFile,copyFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveEquationSources} from '../lib/adaptive-equation-process.js';
async function main(){
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b','adaptive-host-package-'+randomUUID().replaceAll('-',''));
 await mkdir(out,{recursive:false});const published=join(out,'publish'),controller=join(out,'controller');await mkdir(controller);
 await new Promise<void>((ok,fail)=>{const p=spawn('dotnet',['publish',join(root,'src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj'),'--configuration','Release','--no-restore',
  '--output',published,'-p:DebugType=None','-p:DebugSymbols=false'],{cwd:root,shell:false,windowsHide:true,stdio:'inherit'});p.once('error',fail);p.once('close',code=>code===0?ok():fail(Error('host publish failed')));});
 // The ONLY subprocess command is adaptive-session. Its managed closure is
 // copied completely; unused native ONNX runtimes for unrelated CLI modes are
 // deliberately not included. Real container tests must prove this exact path.
 const controllerPins:Record<string,string>={};
 for(const name of(await readdir(published)).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort()){
  await copyFile(join(published,name),join(controller,name));controllerPins[name]=contentHash(await readFile(join(controller,name)));
 }
 const equationPins:Record<string,string>={};
 for(const name of [...adaptiveEquationSources,'adaptive_rho/adaptive_host_ric.py']){
  const target=join(out,'python',name);await mkdir(dirname(target),{recursive:true});await copyFile(join(root,'python',name),target);
  if((adaptiveEquationSources as readonly string[]).includes(name))equationPins[name]=contentHash(await readFile(target));
 }
 await writeFile(join(out,'host-runtime.json'),JSON.stringify({schemaVersion:'14B.adaptive-host-runtime.1',controllerPins,equationPins}),{flag:'wx'});
 await build({entryPoints:[join(root,'infra/bin/adaptive-host.ts')],outfile:join(out,'host.cjs'),bundle:true,platform:'node',target:'node22',format:'cjs',legalComments:'none'});
 await copyFile(join(root,'containers/Dockerfile.adaptive-host'),join(out,'Dockerfile'));
 // Keep dotnet publish output as evidence, but exclude it from the Docker context.
 await writeFile(join(out,'.dockerignore'),'publish/\npackage.json\n',{flag:'wx'});
 const hashes:Record<string,string>={};for(const name of ['host.cjs','host-runtime.json','Dockerfile','.dockerignore','python/adaptive_rho/adaptive_host_ric.py'])hashes[name]=contentHash(await readFile(join(out,name)));
 await writeFile(join(out,'package.json'),JSON.stringify({schemaVersion:'14B.adaptive-host-package.1',cloud:false,controllerPins,equationPins,hashes},null,2),{flag:'wx'});
 console.log(JSON.stringify({out,cloud:false,hashes,controllerFiles:Object.keys(controllerPins).length}));
}
main().catch(e=>{console.error('ADAPTIVE_HOST_PACKAGING_FAILED',e?.message);process.exitCode=1;});
