/** Offline verification of the paired budget-policy reader. No AWS clients. */
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {contentHash} from '../lib/cloud-worker-contract.js';
const exec=promisify(execFile);
async function main(){
 assert.equal(process.argv.length,5);
 const root=resolve(__dirname,'../..'),base=join(root,'artifacts/step14b'),worker=resolve(process.argv[2]),image=process.argv[3],host=resolve(process.argv[4]);
 for(const [dir,prefix]of [[worker,'adaptive-worker-package-'],[host,'adaptive-host-package-']]){
  const rel=relative(base,dir);assert(!isAbsolute(rel)&&new RegExp('^'+prefix+'[a-f0-9]{32}$').test(rel));
 }
 assert.match(image,/^adaptive-rho-adaptive-worker:local-[a-f0-9]{8}$/);
 const workerBytes=await readFile(join(worker,'package.json')),hostBytes=await readFile(join(host,'package.json'));
 const w=JSON.parse(workerBytes.toString()),h=JSON.parse(hostBytes.toString());
 for(const [file,pin]of Object.entries(w.hashes))assert.equal(contentHash(await readFile(join(worker,file))),pin);
 for(const [file,pin]of Object.entries(w.pins))assert.equal(contentHash(await readFile(join(worker,'worker',file))),pin);
 const parallel='AdaptiveRho.Parallel.dll';assert.equal(w.pins[parallel],h.controllerPins[parallel]);
 assert.equal(contentHash(await readFile(join(host,'controller',parallel))),w.pins[parallel]);
 const command=async(args:string[])=>exec('docker',args,{windowsHide:true,timeout:30000,maxBuffer:1048576});
 const inspected=JSON.parse((await command(['image','inspect',image])).stdout)[0];
 assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');assert.equal(inspected.Config.User,'65532:65532');
 assert.deepEqual(inspected.Config.Volumes,{'/tmp':{}},'worker must seed the ECS scratch mount from the image');
 const flags=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1'];
 const installed=JSON.parse((await command([...flags,inspected.Id])).stdout);
 assert.deepEqual(installed,{status:'PASS_INSTALLED_RUNTIME',network:false,files:Object.keys(w.pins).length});
 const manifestBytes=(await command([...flags,'--entrypoint','/usr/local/bin/node',inspected.Id,'-e',
  "process.stdout.write(require('fs').readFileSync('/app/runtime.json'))"])).stdout;
 assert.equal(contentHash(Buffer.from(manifestBytes)),w.hashes['runtime.json']);
 const scratch=JSON.parse((await command([...flags,'--entrypoint','/usr/local/bin/node',inspected.Id,'-e',
  "const fs=require('node:fs');const stat=fs.statSync('/tmp');fs.rmdirSync(fs.mkdtempSync('/tmp/adaptive-check-'));console.log(JSON.stringify({uid:stat.uid,gid:stat.gid,mode:stat.mode&511}));"])).stdout);
 assert.deepEqual(scratch,{uid:65532,gid:65532,mode:0o700});
 const out=join(worker,'verification-'+Date.now());await mkdir(out);
 const result={schemaVersion:'14B.adaptive-policy-worker-package-review.1',status:'PASS_LOCAL_PAIRED_WORKER_RUNTIME',awsCalls:0,
  imageId:inspected.Id,imageBytes:inspected.Size,installed,hostPackageHash:contentHash(hostBytes),workerPackageHash:contentHash(workerBytes),
  scratch,
  sharedPolicyReaderHash:w.pins[parallel],manifestHash:w.hashes['runtime.json'],runtimeFilePins:w.pins,
  workerBootstrapParsingCoveredBy:'AdaptiveWorkerAssignmentTests.OptedInBudgetPolicyIsPartOfTheStrictWorkerBootstrap',
  containerScientificExecutionPerformed:false,published:false,deployAuthorized:false,launchAuthorized:false};
 await writeFile(join(out,'verification.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({out,...result}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
