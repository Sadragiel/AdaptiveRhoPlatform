import {installedAdaptiveHostRuntime,verifyInstalledAdaptiveHost} from '../lib/adaptive-host-runtime.js';
import {runInstalledAdaptiveGateway} from '../lib/adaptive-gateway-host.js';
import {runInstalledAdaptiveController} from '../lib/adaptive-controller-host.js';
import {runInstalledAdaptiveWatchdog} from '../lib/adaptive-watchdog-host.js';
import {runInstalledAdaptiveCompletion} from '../lib/adaptive-completion-host.js';
import {adaptiveRegisteredHostFailureMarker,runInstalledRegisteredAdaptive} from '../lib/adaptive-registered-hosts.js';
import {adaptiveLaunchFailureMarker,runInstalledAdaptiveLaunch} from '../lib/adaptive-launch-host.js';
const controller=new AbortController(),stop=()=>controller.abort();process.once('SIGTERM',stop);process.once('SIGINT',stop);
async function read(maximum:number){const parts:Buffer[]=[];let size=0;for await(const part of process.stdin){size+=part.length;if(size>maximum)throw Error('host input oversized');parts.push(part);}return JSON.parse(Buffer.concat(parts).toString('utf8'));}
async function main(){
 if(process.argv.length!==3)throw Error('one explicit host mode required');
 if(process.argv[2]==='--verify-runtime')return verifyInstalledAdaptiveHost(controller.signal);
 if(process.argv[2]==='--verify-equation'){
  const r=await installedAdaptiveHostRuntime(),value=await read(24*1024*1024);
  if(!value||Object.keys(value).sort().join('|')!=='input|result')throw Error('invalid offline verification request');
  const parts=['input','result'].map(k=>{if(typeof value[k]!=='string')throw Error('base64 required');const b=Buffer.from(value[k],'base64');if(b.toString('base64')!==value[k])throw Error('noncanonical base64');return b;});
  return r.equation.verify(parts[0],parts[1],controller.signal);
 }
 if(process.argv[2]==='--lambda-gateway')return runInstalledAdaptiveGateway(await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-controller')return runInstalledAdaptiveController(await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-watchdog')return runInstalledAdaptiveWatchdog(await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-completion')return runInstalledAdaptiveCompletion(await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-launch')return runInstalledAdaptiveLaunch(await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-registered-controller')return runInstalledRegisteredAdaptive('controller',await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-registered-gateway')return runInstalledRegisteredAdaptive('gateway',await read(32768),controller.signal);
 if(process.argv[2]==='--lambda-registered-watchdog')return runInstalledRegisteredAdaptive('watchdog',await read(32768),controller.signal);
 throw Error('unknown host mode');
}
main().then(result=>{const raw=JSON.stringify(result);if(Buffer.byteLength(raw)>524288)throw Error('host output oversized');console.log(raw);})
 .catch(error=>{const launch=adaptiveLaunchFailureMarker(error),failureCode=launch!=='ADAPTIVE_HOST_FAILED'?launch:adaptiveRegisteredHostFailureMarker(error);
  console.log(JSON.stringify({adaptiveHostFailureCode:failureCode}));console.error(failureCode);process.exitCode=1;})
 .finally(()=>{process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);});
