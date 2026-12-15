import test from 'node:test';
import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertIndexedLambdaPlatform,assertLambdaImageManifest} from '../lib/research-fast-path-lambda-platform.js';

const prepared=JSON.stringify({schemaVersion:2,mediaType:'application/vnd.oci.image.manifest.v1+json',
 config:{digest:'sha256:'+'2'.repeat(64)},layers:[{mediaType:'application/vnd.oci.image.layer.v1.tar+gzip'}]});
const sha=(raw:string)=>contentHash(Buffer.from(raw));
const descriptor={platform:{os:'linux',architecture:'amd64'},mediaType:'application/vnd.oci.image.manifest.v1+json',
 digest:sha(prepared),size:Buffer.byteLength(prepared)};
const index=(source=descriptor)=>JSON.stringify({schemaVersion:2,mediaType:'application/vnd.oci.image.index.v1+json',
 manifests:[source,{annotations:{'vnd.docker.reference.type':'attestation-manifest'}}]});

test('Lambda accepts a pinned runnable OCI manifest and rejects the index itself',()=>{
 const first=index();
 assertIndexedLambdaPlatform(first,prepared,sha(first),descriptor.digest);
 assert.throws(()=>assertLambdaImageManifest('application/vnd.oci.image.index.v1+json'),/single-platform/);
});

test('an indexed platform can neither substitute bytes nor change the architecture',()=>{
 const wrong=index({...descriptor,platform:{os:'linux',architecture:'arm64'}});
 assert.throws(()=>assertIndexedLambdaPlatform(wrong,prepared,sha(wrong),descriptor.digest),/amd64/);
 const right=index();
 assert.throws(()=>assertIndexedLambdaPlatform(right,prepared+' ',sha(right),descriptor.digest));
});
