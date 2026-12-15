/** Local artifact preparation only: no AWS SDK, CLI, credentials or network. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {inspectAdaptivePublishedImage,patchAdaptiveWorkerImage} from '../lib/adaptive-runtime-renewal.js';
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const inputs={
 host:{folder:'adaptive-host-package-e5bc506728144fc1b5c81a988e324a81',tag:'adaptive-rho-adaptive-host:local-e5bc5067',qa:'verification-1789653899934/verification.json',
  platform:'sha256:9bc57ced2ce47f56343f5b6e70c758f64aa4c2c16199343951500f3ebde33086'},
 worker:{folder:'adaptive-worker-package-5e40bd5bdde04c27a037b643076b938a',tag:'adaptive-rho-adaptive-worker:local-5e40bd5b',qa:'verification-1789654164224/verification.json',
  platform:'sha256:dfb1bab2509c6df60f7d134bc9691c3e02bd8cd4c749de89c054d042f699b885'},
};
function read(path:string){return JSON.parse(readFileSync(path,'utf8'));}
async function main(){assert.equal(process.argv.length,2);const out=join(art,'adaptive-runtime-renewal-'+randomUUID());mkdirSync(out);
 const save=(name:string,value:unknown)=>writeFileSync(join(out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'}),pins:Record<string,any>={};
 for(const [kind,i]of Object.entries(inputs)){
  const dir=join(art,i.folder),qa=read(join(dir,i.qa)),manifest=read(join(dir,'package.json'));
  assert.equal(qa.awsCalls,0);assert.equal(qa.imageId,i.platform);assert.equal(qa.packageHash??qa.workerPackageHash,contentHash(readFileSync(join(dir,'package.json'))));
  for(const [file,pin]of Object.entries(manifest.hashes))assert.equal(contentHash(readFileSync(join(dir,file))),pin);
  for(const [file,pin]of Object.entries(qa.sourcePins??{}))assert.equal(contentHash(readFileSync(join(root,file))),pin,'source drift: '+file);
  const run=(bin:string,args:string[])=>execFileSync(bin,args,{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:8e6});
  const inspected=JSON.parse(run('docker',['image','inspect',i.tag]))[0];assert.equal(inspected.Id,i.platform);assert.equal(inspected.Os,'linux');assert.equal(inspected.Architecture,'amd64');
  const archive=join(out,kind+'.tar');run('docker',['image','save','--output',archive,i.tag]);
  const entry=(digest:string)=>{assert.match(digest,/^sha256:[a-f0-9]{64}$/);assert.equal(digest.length,71);return run('tar',['-xOf',archive,'blobs/sha256/'+digest.slice(7)]);};
  const raw=entry(i.platform),m=JSON.parse(raw),configRaw=entry(m.config.digest);assert.equal(contentHash(Buffer.from(configRaw)),m.config.digest);
  const config=JSON.parse(configRaw);assert.equal(config.os,'linux');assert.equal(config.architecture,'amd64');assert.equal(config.config.User,'65532:65532');
  const digests=inspectAdaptivePublishedImage(raw,{platformDigest:i.platform,configDigest:m.config.digest});
  writeFileSync(join(out,kind+'-manifest.json'),raw,{flag:'wx'});
  pins[kind]={...i,...digests,packageHash:contentHash(readFileSync(join(dir,'package.json'))),qaHash:contentHash(readFileSync(join(dir,i.qa))),
   publicationTag:'step14b-adaptive-policy-'+kind+'-'+i.folder.split('-').at(-1)};
 }
 const technical=read(join(root,'configs/adaptive-technical-envelope.json'));assert.equal(technical.acceptance.requiresObservedOneToTwoTransition,false);
 const baseline='adaptive-baseline-ec34e08b-fed6-4db1-8925-e19d3501c518',raw=readFileSync(join(art,baseline,'ExecutionPlane-template.json'),'utf8'),b=JSON.parse(raw.replaceAll('<ACCOUNT_ID>','000000000000'));
 const old=b.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image.split('@')[1],preview=patchAdaptiveWorkerImage(b,hash(b),'000000000000',old,pins.worker.platformDigest);
 save('worker-template.normalized-NOT-DEPLOYABLE.json',preview.template);
 const result={schemaVersion:'14B.adaptive-runtime-renewal-local.1',status:'PASS_LOCAL_PAIRED_PUBLICATION_AND_WORKER_PROJECTION',awsCalls:0,sourceBaseline:baseline,
  normalizedPreviewOnly:true,pins,workerProjection:{modified:preview.modified,added:preview.added,retainedReplacements:preview.retainedReplacements},
  hostPhaseRequiresActualWorkerReadback:true,technicalEnvelopeHash:contentHash(readFileSync(join(root,'configs/adaptive-technical-envelope.json'))),
  syntheticVersionsGenerated:false,publicationAuthorized:false,deploymentAuthorized:false,launchAuthorized:false};save('review.json',result);console.log(JSON.stringify({out,...result}));
}
main().catch(e=>{console.error('LOCAL_RUNTIME_RENEWAL_FAILED',e?.message);process.exitCode=1;});
