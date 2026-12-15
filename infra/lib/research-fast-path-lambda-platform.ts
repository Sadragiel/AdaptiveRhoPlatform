import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

export function assertLambdaImageManifest(mediaType:unknown){
 assert(mediaType==='application/vnd.oci.image.manifest.v1+json'||
  mediaType==='application/vnd.docker.distribution.manifest.v2+json',
 'Lambda requires a single-platform image manifest digest');
}

export function assertIndexedLambdaPlatform(indexRaw:string,platformRaw:string,indexDigest:string,platformDigest:string){
 assert.equal(contentHash(Buffer.from(indexRaw)),indexDigest);
 assert.equal(contentHash(Buffer.from(platformRaw)),platformDigest);
 const index=JSON.parse(indexRaw),platform=JSON.parse(platformRaw);
 assert.equal(index.schemaVersion,2);
 assert.equal(index.mediaType,'application/vnd.oci.image.index.v1+json');
 const runnable=index.manifests.filter((entry:any)=>entry.annotations?.['vnd.docker.reference.type']!=='attestation-manifest');
 assert.equal(runnable.length,1,'exactly one runnable image required');
 const [target]=runnable;
 assert.equal(target.digest,platformDigest);
 assert.equal(target.size,Buffer.byteLength(platformRaw));
 assert.equal(target.platform?.os,'linux');
 assert.equal(target.platform?.architecture,'amd64');
 assert.equal(target.mediaType,platform.mediaType);
 assert.equal(platform.schemaVersion,2);
 assertLambdaImageManifest(platform.mediaType);
 assert(platform.config&&Array.isArray(platform.layers)&&platform.layers.length>0);
 assert(platform.layers.every((layer:any)=>layer.mediaType==='application/vnd.oci.image.layer.v1.tar+gzip'||
  layer.mediaType==='application/vnd.docker.image.rootfs.diff.tar.gzip'),'unsupported Lambda layer media type');
}
