import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {adoptAdaptivePairRelease} from '../lib/adaptive-paired-release-inputs.js';
function fixture(){const art=join(__dirname,'../../artifacts/step14b'),d=join(art,'adaptive-paired-runtime-publication-20260917/readback-6f1c4ca8-fa0f-4f78-beae-571e645b059b'),
  inventory=join(art,'adaptive-runtime-renewal-700baad6-d3a9-4e46-b76d-4cbfa7978fb9'),json=(name:string)=>JSON.parse(readFileSync(join(d,name+'.json'),'utf8'));
 return{inventoryBytes:readFileSync(join(inventory,'review.json')),complete:json('complete'),images:{host:json('host-verified'),worker:json('worker-verified')},
  manifests:{host:readFileSync(join(inventory,'host-manifest.json'),'utf8'),worker:readFileSync(join(inventory,'worker-manifest.json'),'utf8')}};}
test('actual frozen pair readbacks are adopted without inventing resource versions or authority',()=>{
 const f=fixture(),r=adoptAdaptivePairRelease(f);assert.equal(r.images.host.platformDigest,f.images.host.platformDigest);
 assert.equal(r.images.worker.platformDigest,f.images.worker.platformDigest);assert.equal(r.requiresFreshCloudPreflight,true);assert.equal(r.deploymentAuthorized,false);
});
for(const kind of ['inventory','host-digest','config','manifest','tag','repository','completion','time','deployment'] as const)test('pair adoption refuses '+kind+' drift',()=>{
 const f=fixture();if(kind==='inventory')f.inventoryBytes=Buffer.from('{}');if(kind==='host-digest')f.images.host.platformDigest=f.images.worker.platformDigest;
 if(kind==='config')f.images.worker.configDigest=f.images.host.configDigest;if(kind==='manifest')f.images.host.manifest+=' ';
 if(kind==='tag')f.images.worker.detail.imageTags=[];if(kind==='repository')f.images.host.detail.repositoryName='other';
 if(kind==='completion')f.complete.imagesVerified=1;if(kind==='time')f.images.worker.at='2099-01-01T00:00:00Z';if(kind==='deployment')f.images.host.deployed=true;
 assert.throws(()=>adoptAdaptivePairRelease(f));
});
