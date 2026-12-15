/** Actual Docker QA; local network-none/read-only processes, no AWS API calls. */
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {contentHash} from '../lib/cloud-worker-contract.js';
async function command(args:string[],allowFailure=false){
 return new Promise<{code:number;stdout:string;stderr:string}>((ok,fail)=>{
  const p=spawn('docker',args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']}),out:Buffer[]=[],err:Buffer[]=[];let size=0;
  const timer=setTimeout(()=>p.kill(),60000);
  for(const [stream,chunks]of [[p.stdout,out],[p.stderr,err]]as const)stream.on('data',(b:Buffer)=>{size+=b.length;if(size>1048576)p.kill();else chunks.push(b);});
  p.once('error',fail);p.once('close',code=>{clearTimeout(timer);const value={code:code??-1,stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString()};
   if(value.code!==0&&!allowFailure)fail(Error('local Docker QA failed: '+value.stderr.slice(-2000)));else ok(value);});
 });
}
async function main(){
 assert.equal(process.argv.length,4);const root=resolve(__dirname,'../..'),dir=resolve(process.argv[2]),image=process.argv[3],base=join(root,'artifacts/step14b');
 const rel=relative(base,dir);assert.ok(!rel.startsWith('..')&&!isAbsolute(rel)&&/^adaptive-host-package-[a-f0-9]{32}$/.test(rel));
 assert.match(image,/^adaptive-rho-adaptive-host:local-[a-f0-9]{8}$/);
 const manifest=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
 for(const [name,sha]of Object.entries(manifest.hashes))assert.equal(contentHash(await readFile(join(dir,name))),sha);
 const out=join(dir,'verification-'+Date.now());await mkdir(out);
 const inspected=JSON.parse((await command(['image','inspect',image])).stdout)[0];assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');assert.equal(inspected.Config.User,'65532:65532');
 const flags=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1'];
 const runtime=JSON.parse((await command([...flags,image])).stdout);assert.equal(runtime.status,'PASS_INSTALLED_ADAPTIVE_HOST');
 const script=join(root,'python/scripts/verify_adaptive_host_container.py'),evidence=join(root,'artifacts/step14b/adaptive-worker-local-1789558000087'),
  observerEvidence=join(root,'artifacts/step14b/adaptive-observer-local-1789558739417');
 const actual=JSON.parse((await command([...flags,'--mount',`type=bind,source=${script},target=/qa/verify.py,readonly`,
  '--mount',`type=bind,source=${evidence},target=/evidence,readonly`,
  '--mount',`type=bind,source=${observerEvidence},target=/observer-evidence,readonly`,'--entrypoint','/usr/local/bin/python3.12',image,'/qa/verify.py'])).stdout);
 assert.equal(actual.status,'PASS_ACTUAL_ADAPTIVE_HOST_CONTAINER');
 const failureScript=join(root,'python/scripts/verify_adaptive_host_failure_code.py'),failureRedaction=JSON.parse((await command([...flags,
  '--mount',`type=bind,source=${failureScript},target=/qa/failure.py,readonly`,'--entrypoint','/usr/local/bin/python3.12',image,'/qa/failure.py'])).stdout);
 assert.deepEqual(failureRedaction,{status:'PASS_ADAPTIVE_HOST_FAILURE_CODE_REDACTION',knownStageVisible:true,launchStageVisible:true,unknownAndMixedStderrSuppressed:true,canonicalStdoutSideChannel:true,awsCalls:0});
 assert.deepEqual(actual.reservedOverheadPolicyRepair,{version:'14B.reserved-overhead-policy.1',desiredWorkers:[1,2],fullCostPreserved:true,full95Stop:true,syntheticMetrics:true});
 const bad=JSON.parse(await readFile(join(dir,'host-runtime.json'),'utf8'));bad.controllerPins['AdaptiveRho.Parallel.dll']='sha256:'+'0'.repeat(64);
 const badPath=join(out,'corrupted-test-runtime.json');await writeFile(badPath,JSON.stringify(bad),{flag:'wx'});
 const refused=await command([...flags,'--mount',`type=bind,source=${badPath},target=/app/host-runtime.json,readonly`,image],true);
 assert.equal(refused.code,1);assert.equal(refused.stdout,'{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED"}\n');assert.equal(refused.stderr.trim(),'ADAPTIVE_HOST_FAILED');
 const sourcePins:Record<string,string>={};for(const path of ['infra/lib/adaptive-host-runtime.ts','infra/lib/adaptive-gateway-host.ts','infra/bin/adaptive-host.ts',
  'infra/lib/adaptive-controller-host.ts','infra/lib/adaptive-controller-scope.ts','infra/lib/adaptive-controller-input.ts','infra/lib/adaptive-controller-journal.ts','infra/lib/adaptive-inbox-observer.ts',
  'infra/lib/adaptive-watchdog-host.ts','infra/lib/durable-execution.ts','infra/lib/epoch-watchdog.ts','infra/lib/scientific-watchdog-v2.ts',
  'infra/lib/adaptive-registered-hosts.ts','infra/lib/adaptive-runtime-registry.ts','infra/lib/adaptive-versioned-objects.ts','infra/lib/adaptive-completion-host.ts',
  'infra/lib/adaptive-launch-host.ts','infra/lib/adaptive-launch-capsule.ts','infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-launch-evidence.ts','infra/lib/adaptive-controller-start.ts',
  'infra/lib/adaptive-admission-budget.ts','infra/lib/adaptive-scientific-admission.ts','infra/lib/adaptive-controller-completion-workflow.ts',
  'infra/scripts/package-adaptive-host.ts','infra/scripts/verify-adaptive-host-package.ts','python/adaptive_rho/adaptive_host_ric.py','python/scripts/verify_adaptive_host_container.py',
  'python/scripts/verify_adaptive_host_failure_code.py','containers/Dockerfile.adaptive-host'])
  sourcePins[path]=contentHash(await readFile(join(root,path)));
 const result={status:'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE',awsCalls:0,imageId:inspected.Id,imageBytes:inspected.Size,runtime,actual,failureRedaction,
  corruptedRuntimeRejected:true,sourcePins,packageHash:contentHash(await readFile(join(dir,'package.json')))};
 await writeFile(join(out,'verification.json'),JSON.stringify(result,null,2),{flag:'wx'});
 console.log(JSON.stringify({out,status:result.status,imageId:result.imageId,imageBytes:result.imageBytes,runtime,actual}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
