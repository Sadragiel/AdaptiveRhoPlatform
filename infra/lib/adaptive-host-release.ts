import assert from 'node:assert/strict';
import {adaptiveConfiguredHostIds} from './adaptive-host-release-template.js';
import {contentHash} from './cloud-worker-contract.js';
export const adaptiveHostReleasePin=Object.freeze({
 folder:'adaptive-host-package-2bc6cfe392a54a448dafd429c0db7514',local:'adaptive-rho-adaptive-host:local-2bc6cfe3',
 tag:'step14b-adaptive-host-2bc6cfe392a54a448dafd429c0db7514',
 index:'sha256:d7bb62cfb9933e671e3c542991ed40bc5ef0658307d3f8aa163bdafdcb3ed0e4',
 platform:'sha256:3972aebd3d0027db6de16ecfbb2dbfaf7a5bdf3ee705e31fcdd12ab93da5ac10',
 config:'sha256:da8d22a639343cf1b72293f50ec00c70ec0c2fc7e0a4c88608bba6f5c4c62766',
 hostCode:'sha256:6369ca5fd4bc5be28436c2a0830f0740f9088378053e7207e6f0bceb3ecec9a4',
 hostRuntime:'sha256:1bd64c2d76bfde34cbe8a1b1f35b79975020970844575d213ece8dcdee79c9b4',
});
/** Pure gate; the caller must also compare the complete CFN proposed template
 * with patchAdaptiveConfiguredHosts against a freshly read unchanged baseline. */
export function reviewAdaptiveHostReleaseChangeSet(changeSet:any,target:any){
 assert.equal(changeSet.Status,'CREATE_COMPLETE');assert.equal(changeSet.ExecutionStatus,'AVAILABLE');assert(!changeSet.NextToken);
 assert.equal(changeSet.IncludeNestedStacks??false,false);
 const changes=changeSet.Changes.map((v:any)=>v.ResourceChange),expected=[...adaptiveConfiguredHostIds,'AdaptiveGatewayFunction'];
 assert.equal(changes.length,14);assert.deepEqual(changes.map((c:any)=>c.LogicalResourceId).sort(),expected.sort());
 for(const c of changes){assert.equal(c.ResourceType,target.Resources[c.LogicalResourceId].Type);assert(!c.ModuleInfo);assert(!c.Replacement||c.Replacement==='False');
  if(c.LogicalResourceId==='AdaptiveGatewayFunction'){
   assert.equal(c.Action,'Modify');assert.deepEqual(c.Scope,['Properties']);assert(c.Details?.length>0);
   for(const d of c.Details){assert.equal(d.Target?.Attribute,'Properties');assert(['Code','Environment'].includes(d.Target?.Name));assert.equal(d.Target?.RequiresRecreation,'Never');}
  }else assert.equal(c.Action,'Add');
 }
 return {changes:changes.map((c:any)=>({id:c.LogicalResourceId,type:c.ResourceType,action:c.Action})),executeAuthorized:false,launchAuthorized:false};
}
export function inspectAdaptiveHostReleaseManifest(indexRaw:string,platformRaw:string){
 const p=adaptiveHostReleasePin;assert.equal(contentHash(Buffer.from(indexRaw)),p.index);assert.equal(contentHash(Buffer.from(platformRaw)),p.platform);
 const index=JSON.parse(indexRaw),manifest=JSON.parse(platformRaw);assert.equal(index.schemaVersion,2);assert.equal(manifest.schemaVersion,2);
 assert.equal(index.mediaType,'application/vnd.oci.image.index.v1+json');
 const entries=index.manifests.filter((v:any)=>v.platform?.os==='linux'&&v.platform?.architecture==='amd64');
 assert.equal(entries.length,1);assert.equal(entries[0].digest,p.platform);assert.equal(manifest.config?.digest,p.config);
 assert(['application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'].includes(manifest.mediaType));assert(manifest.layers.length>0);
 return {index:p.index,platform:p.platform,config:p.config};
}
