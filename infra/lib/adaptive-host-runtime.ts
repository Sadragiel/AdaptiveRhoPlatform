import {readFile,readdir,stat} from 'node:fs/promises';
import {join,isAbsolute,basename} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {adaptiveControllerProcess} from './adaptive-controller-process.js';
import {adaptiveEquationProcess,adaptiveEquationSources} from './adaptive-equation-process.js';

const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==keys.sort().join('|'))throw Error('invalid host runtime shape');};
const hash=(v:unknown):v is string=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
export interface AdaptiveHostRuntimeManifest {schemaVersion:'14B.adaptive-host-runtime.1';controllerPins:Record<string,string>;equationPins:Record<string,string>}
export function parseAdaptiveHostRuntime(raw:string):AdaptiveHostRuntimeManifest {
 if(Buffer.byteLength(raw)>32768)throw Error('host manifest oversized');const v=JSON.parse(raw);exact(v,['schemaVersion','controllerPins','equationPins']);
 if(v.schemaVersion!=='14B.adaptive-host-runtime.1')throw Error('unsupported host runtime');
 for(const pins of [v.controllerPins,v.equationPins])if(!pins||Array.isArray(pins)||typeof pins!=='object'||Object.values(pins).some(h=>!hash(h)))throw Error('invalid host pins');
 const names=Object.keys(v.controllerPins);
 if(names.length>32||['AdaptiveRho.Cli.dll','AdaptiveRho.Parallel.dll','AdaptiveRho.Cli.deps.json','AdaptiveRho.Cli.runtimeconfig.json'].some(n=>!names.includes(n))||
  names.some(n=>basename(n)!==n||!/^[A-Za-z0-9._-]+\.(dll|deps.json|runtimeconfig.json)$/.test(n)))throw Error('incomplete controller pins');
 exact(v.equationPins,[...adaptiveEquationSources]);return v;
}
/** Image-fixed paths in production; root override exists only for local tests. */
export async function installedAdaptiveHostRuntime(root='/app',dotnet='/usr/share/dotnet/dotnet',python='/usr/local/bin/python3.12') {
 if(![root,dotnet,python].every(isAbsolute))throw Error('host runtime requires absolute paths');
 const file=join(root,'host-runtime.json');if((await stat(file)).size>32768)throw Error('host manifest oversized');
 const manifest=parseAdaptiveHostRuntime(await readFile(file,'utf8')),controllerRoot=join(root,'controller'),equationRoot=join(root,'python');
 const names=(await readdir(controllerRoot)).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort();
 if(JSON.stringify(names)!==JSON.stringify(Object.keys(manifest.controllerPins).sort()))throw Error('host inventory mismatch');
 for(const [name,pin]of Object.entries(manifest.controllerPins))if(contentHash(await readFile(join(controllerRoot,name)))!==pin)throw Error('host controller pin mismatch');
 for(const [name,pin]of Object.entries(manifest.equationPins))if(contentHash(await readFile(join(equationRoot,name)))!==pin)throw Error('host equation pin mismatch');
 return {manifest,controller:adaptiveControllerProcess({dotnet,dll:join(controllerRoot,'AdaptiveRho.Cli.dll'),cwd:root,timeoutMs:10000,pins:manifest.controllerPins}),
  equation:adaptiveEquationProcess({python,root:equationRoot,pins:manifest.equationPins})};
}

export async function verifyInstalledAdaptiveHost(signal:AbortSignal){
 const r=await installedAdaptiveHostRuntime();
 const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:'offline-host-selfcheck',
  Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:1,TaskAllocation:2,RestartLimit:3,ConfigurationHash:'sha256:'+'a'.repeat(64),EpochId:'initial',ExperimentId:'offline-host-selfcheck'},
  LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:4,DeadlineUnixSeconds:2000},Bounds:{MaximumWorkers:2},
  MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100,TelemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}};
 const created=JSON.parse(await r.controller(JSON.stringify(request),signal)),inspected=JSON.parse(await r.controller(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'inspect',State:created.State}),signal));
 if(JSON.stringify(inspected.State)!==JSON.stringify(created.State)||created.State.SchemaVersion!=='14B.adaptive-session.2'||created.State.Campaign.Starts.length!==0)
  throw Error('installed actual controller selfcheck failed');
 return {status:'PASS_INSTALLED_ADAPTIVE_HOST',network:false,controllerFiles:Object.keys(r.manifest.controllerPins).length,equationFiles:Object.keys(r.manifest.equationPins).length,
  equationSourceHash:r.equation.sourceHash,controllerStateHash:contentHash(Buffer.from(JSON.stringify(created.State)))};
}
