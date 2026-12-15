import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,cp,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseReadyTestSpec,readyTestSpecHash} from '../lib/ready-interruption-hook.js';
import {parseScientificBundle} from '../lib/scientific-worker.js';
async function main(){
 const root=resolve('..'), source=join(root,'artifacts/step14a/image-59170039d56c484b9e1da0ce206138d0');
 const output=join(root,'artifacts/step14b','ready-image-'+randomUUID().replaceAll('-',''));
 const runtime=JSON.parse(await readFile(join(source,'runtime.json'),'utf8'));
 assert.equal(contentHash(await readFile(join(source,'worker/AdaptiveRho.Worker.dll'))),'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18');
 const bundle=JSON.parse(await readFile(join(root,'artifacts/step14b/interrupt-packet-20260911/scientific-input.json'),'utf8'));
 bundle.experiment_id='step14b-interrupt-ready-20260911';
 const bytes=Buffer.from(JSON.stringify(bundle));
 const spec=parseReadyTestSpec({version:'ready-interruption-v1',work:{experimentId:bundle.experiment_id,taskClass:'execution',configurationHash:bundle.configuration_hash},
   inputSha256:contentHash(bytes),codeRevision:runtime.code_revision,holdSeconds:120});
 parseScientificBundle(bytes,spec.work,spec.codeRevision);
 await mkdir(output);await cp(join(source,'worker'),join(output,'worker'),{recursive:true,errorOnExist:true,force:false});
 await copyFile(join(root,'containers/Dockerfile.execution'),join(output,'Dockerfile'));
 await writeFile(join(output,'runtime.json'),JSON.stringify({...runtime,interruption_test:spec}),{flag:'wx'});
 await writeFile(join(output,'scientific-input.json'),bytes,{flag:'wx'});
 await writeFile(join(output,'proposal.json'),JSON.stringify({stage:'local-image-only-not-submitted',work:spec.work,inputSha256:spec.inputSha256,
   specSha256:readyTestSpecHash(spec),workerDllSha256:runtime.worker_dll_sha256,limits:{maxTaskStarts:3,maxConcurrentTasks:2,vcpu:1,memoryGiB:2},
   missing:'New cloud driver/readiness permission/preflight/explicit run approval; no envelope or cost approval yet.'},null,2),{flag:'wx'});
 console.log(output);
}
main().catch(e=>{console.error(e.name);process.exitCode=1;});
