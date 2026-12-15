import {readFile,stat} from 'node:fs/promises';
import {inspectAdaptiveWorkerRuntime,type AdaptiveWorkerRuntime} from './adaptive-scientific-worker.js';
import {runAdaptiveAwsWorker} from './adaptive-worker-host.js';
import type {AdaptiveWorkerAddress} from './adaptive-worker-http.js';
export function adaptiveWorkerAddressFromEnvironment(env:NodeJS.ProcessEnv):AdaptiveWorkerAddress {
  const result={url:env.ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL,campaign:env.ADAPTIVE_RHO_ADAPTIVE_CAMPAIGN,
    token:env.ADAPTIVE_RHO_ADAPTIVE_ATTEMPT,dispatchHash:env.ADAPTIVE_RHO_ADAPTIVE_DISPATCH_HASH};
  if(Object.values(result).some(v=>typeof v!=='string'||!v))throw Error('adaptive task environment incomplete');
  // Detailed validation belongs to the transport, before any signed request.
  return result as AdaptiveWorkerAddress;
}
export async function installedAdaptiveWorkerRuntime():Promise<AdaptiveWorkerRuntime> {
  const path='/app/runtime.json';if((await stat(path)).size>32768)throw Error('adaptive runtime manifest oversized');
  const value=JSON.parse(await readFile(path,'utf8'));
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join('|')!=='pins|schemaVersion'||
    value.schemaVersion!=='14B.adaptive-worker-runtime.1'||!value.pins||typeof value.pins!=='object'||Array.isArray(value.pins))throw Error('invalid adaptive runtime manifest');
  const runtime={dotnet:'/usr/share/dotnet/dotnet',dll:'/app/worker/AdaptiveRho.Worker.dll',workspaceRoot:'/tmp',pins:value.pins,endpoint:'aws'};
  await inspectAdaptiveWorkerRuntime(runtime);return runtime;
}
/** No network or computation unless explicitly started in task mode. */
export async function adaptiveWorkerMain(args:string[],signal:AbortSignal) {
  if(args.length!==1||!['--verify-runtime','--adaptive-worker'].includes(args[0]))throw Error('invalid adaptive worker command');
  const runtime=await installedAdaptiveWorkerRuntime();
  if(args[0]==='--verify-runtime')return {status:'PASS_INSTALLED_RUNTIME',network:false,files:Object.keys(runtime.pins).length};
  const result=await runAdaptiveAwsWorker(runtime,adaptiveWorkerAddressFromEnvironment(process.env),signal);
  // Locator is a publication observation, never a controller success receipt.
  return {status:'RESULT_PUBLISHED_PENDING_COLLECTION',result:result.result};
}
