import assert from 'node:assert/strict';
import {adaptiveFoundationIds} from './adaptive-foundation-template.js';
import {contentHash} from './cloud-worker-contract.js';
export const foundationReleaseDirectory='adaptive-foundation-release-20260917';
export const foundationImagePins={
 host:{folder:'adaptive-host-package-0353bf91f5db4d8298dd0e98ca2857f5',local:'adaptive-rho-adaptive-host:local-0353bf91',
  tag:'step14b-adaptive-host-0353bf91f5db4d8298dd0e98ca2857f5',index:'sha256:de91f8a3c50b364601331eb6abdf71cc00314fe706a068896c593920fb92152d',
  platform:'sha256:2968e9c45bd87e284a3b84dd667efe045949d10d612375375e785a51834e9497',
  files:{'host.cjs':'sha256:cb8b26bd5aac41a61f7c534cf0c111f69d574cc7767a87100edeccf6915ba083','host-runtime.json':'sha256:1bd64c2d76bfde34cbe8a1b1f35b79975020970844575d213ece8dcdee79c9b4'}},
 worker:{folder:'adaptive-worker-package-3c77bda3ea57496bb132b7d63008e76a',local:'adaptive-rho-adaptive-worker:local-3c77bda3',
  tag:'step14b-adaptive-worker-3c77bda3ea57496bb132b7d63008e76a',index:'sha256:dcd1a6545dd7897b7400e0681a1c8bfd87818c7d7f5fc51c96e56b3d13c2fc7e',
  platform:'sha256:2653ecf504bfd7df5a68ad90572221f183f9739683bdaee124161db8e8f7cf98',
  files:{'worker.cjs':'sha256:9d8d56b22f3026a5e85dbb9bc86bb73ab2713de5aa5eb3d9a757dc9601a93fa8','runtime.json':'sha256:ebccf5f96768afe1209521f4201f0c877daea071d808ba4b8a4691a032bf9a43'}}
} as const;
export function inspectFoundationManifest(kind:keyof typeof foundationImagePins,indexBytes:string,platformBytes:string){
 const p=foundationImagePins[kind];assert.equal(contentHash(Buffer.from(indexBytes)),p.index);
 assert.equal(contentHash(Buffer.from(platformBytes)),p.platform);
 const index=JSON.parse(indexBytes),manifest=JSON.parse(platformBytes);
 assert.equal(index.schemaVersion,2);assert.equal(index.mediaType,'application/vnd.oci.image.index.v1+json');
 const platforms=index.manifests.filter((m:any)=>m.platform?.os==='linux'&&m.platform?.architecture==='amd64');
 assert.equal(platforms.length,1);assert.equal(platforms[0].digest,p.platform);
 assert.equal(manifest.schemaVersion,2);assert(['application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'].includes(manifest.mediaType));
 assert(/^sha256:[0-9a-f]{64}$/.test(manifest.config?.digest));assert(manifest.layers?.length>0);
 return {index:p.index,platform:p.platform,config:manifest.config.digest,platformIsSingleArchitecture:true};
}
export function reviewFoundationChangeSet(changeSet:any,target:any){
 assert.equal(changeSet.Status,'CREATE_COMPLETE');assert.equal(changeSet.ExecutionStatus,'AVAILABLE');assert(!changeSet.NextToken);
 assert.equal(changeSet.IncludeNestedStacks??false,false);const changes=changeSet.Changes.map((c:any)=>c.ResourceChange);
 assert.equal(changes.length,10);assert.deepEqual(changes.map((c:any)=>c.LogicalResourceId).sort(),[...adaptiveFoundationIds].sort());
 for(const c of changes){assert.equal(c.Action,'Add');assert.equal(c.ResourceType,target.Resources[c.LogicalResourceId].Type);
  assert(!c.Replacement||c.Replacement==='False');assert(!c.ModuleInfo);}
 return changes.map((c:any)=>({id:c.LogicalResourceId,type:c.ResourceType,action:c.Action}));
}
