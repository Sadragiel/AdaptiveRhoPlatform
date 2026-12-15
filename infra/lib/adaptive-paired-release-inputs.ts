/** Offline adoption of the frozen pair's ACTUAL completed ECR readbacks.
 * Historical verification is input provenance, never fresh cloud authority. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {inspectAdaptivePublishedImage} from './adaptive-runtime-renewal.js';
export const approvedAdaptivePairInventoryHash='sha256:e3b95a7c4774571cec9e28321e6c216ccf058f5b25341563b50d883347ed8f59';
export function adoptAdaptivePairRelease(i:{inventoryBytes:Uint8Array;complete:any;images:Record<'host'|'worker',any>;manifests:Record<'host'|'worker',string>}) {
  assert.equal(contentHash(i.inventoryBytes),approvedAdaptivePairInventoryHash,'pair inventory drift');
  const inventory=JSON.parse(Buffer.from(i.inventoryBytes).toString('utf8')),c=i.complete;
  assert.equal(c.approval,'ADAPTIVE-PAIRED-RUNTIME-PUBLISH');assert.equal(c.imagesVerified,2);assert.equal(c.overwrites,0);
  for(const k of ['deployment','iamChanges','changeSets','invocations','funding','experiments'])assert.equal(c[k],false);
  assert(Number.isFinite(Date.parse(c.at)));assert.deepEqual(Object.keys(i.images).sort(),['host','worker']);assert.deepEqual(Object.keys(i.manifests).sort(),['host','worker']);
  const images=Object.fromEntries((['host','worker'] as const).map(kind=>{
    const p=inventory.pins[kind],r=i.images[kind];assert.equal(r.tag,p.publicationTag);assert.equal(r.deployed,false);
    assert(Number.isFinite(Date.parse(r.at))&&Date.parse(r.at)<=Date.parse(c.at));
    assert.equal(r.platformDigest,p.platformDigest);assert.equal(r.configDigest,p.configDigest);
    assert.equal(r.detail.repositoryName,'adaptive-rho-dev-workers');assert.equal(r.detail.imageDigest,p.platformDigest);
    assert(Array.isArray(r.detail.imageTags)&&r.detail.imageTags.includes(p.publicationTag));
    assert.equal(r.manifest,i.manifests[kind]);inspectAdaptivePublishedImage(r.manifest,{platformDigest:p.platformDigest,configDigest:p.configDigest});
    return[kind,{tag:p.publicationTag,platformDigest:p.platformDigest,configDigest:p.configDigest,packageHash:p.packageHash,qaHash:p.qaHash,
      receiptHash:contentHash(Buffer.from(JSON.stringify(r)))}];
  })) as Record<'host'|'worker',{tag:string;platformDigest:string;configDigest:string;packageHash:string;qaHash:string;receiptHash:string}>;
  return{schemaVersion:'14B.adaptive-paired-release-inputs.1',inventoryHash:approvedAdaptivePairInventoryHash,
    completeReceiptHash:contentHash(Buffer.from(JSON.stringify(c))),verifiedAt:c.at,images,
    historicalPublicationOnly:true,requiresFreshCloudPreflight:true,deploymentAuthorized:false,launchAuthorized:false};
}
