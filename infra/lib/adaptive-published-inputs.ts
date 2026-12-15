/** Adopt immutable receipts as local deployment INPUTS, never as deployment
 * authority. Both source and saved exact-version download bytes must match the
 * independent approved inventory. No SDK, pricing, version prediction or I/O. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

export interface PublishedInputObject {
  name: string; kind: 'zip' | 'setting'; file: string; key: string;
  sha256: string; bytes: number;
}
export interface AdaptivePublicationInput {
  complete: any;
  approved: PublishedInputObject[];
  image: {tag: string; digest: string; configDigest: string};
  sourceBytes: Record<string, Uint8Array>;
  downloaded: Record<string, {versionId: string; bytes: Uint8Array}>;
}
const kinds = ['controller', 'observer', 'dispatcher'] as const;
const settings = ['generation', 'evaluation', 'training', 'selection', 'reduction', 'execution-0', 'execution-1'];
const names = [...kinds, ...settings].sort();
export function adoptAdaptivePublishedInputs(i: AdaptivePublicationInput) {
  const c = i.complete;
  assert.equal(c.objects, 10); assert.equal(c.images, 1); assert.equal(c.overwrites, 0);
  for (const k of ['postIdle', 'stacksUnchanged', 'adaptiveHostsDisabled']) assert.equal(c[k], true);
  for (const k of ['deployed', 'funded', 'invoked']) assert.equal(c[k], false);
  assert(Number.isFinite(Date.parse(c.at)), 'missing historical verification time');
  assert.equal(i.approved.length, 10); assert.equal(c.verified.length, 10);
  assert.deepEqual(i.approved.map(x => x.name).sort(), names);
  assert.deepEqual(c.verified.map((x: any) => x.name).sort(), names);
  assert.deepEqual(Object.keys(i.sourceBytes).sort(), names);
  assert.deepEqual(Object.keys(i.downloaded).sort(), names);
  assert.equal(new Set(i.approved.map(x => x.key)).size, 10);
  const objects = i.approved.map(a => {
    assert(/^[A-Za-z0-9/_.-]+$/.test(a.file) && !a.file.split('/').includes('..'));
    assert(/^sha256:[a-f0-9]{64}$/.test(a.sha256) && a.sha256.length === 71);
    assert(Number.isSafeInteger(a.bytes) && a.bytes > 0);
    assert.equal(a.kind, kinds.includes(a.name as any) ? 'zip' : 'setting');
    const r = c.verified.find((x: any) => x.name === a.name);
    const {version_id: versionId, verifiedByExactVersionRead, ...expected} = r;
    assert.deepEqual(expected, a, 'receipt differs from approved immutable input');
    assert.equal(verifiedByExactVersionRead, true);
    assert(typeof versionId === 'string' && versionId.length > 0 && versionId.length <= 1024);
    assert(!['null', 'PENDING', 'UNPUBLISHED'].includes(versionId) && !/[\x00-\x1f\x7f]/.test(versionId));
    assert.equal(i.downloaded[a.name].versionId, versionId);
    for (const b of [i.sourceBytes[a.name], i.downloaded[a.name].bytes]) {
      assert.equal(b.byteLength, a.bytes); assert.equal(contentHash(b), a.sha256);
    }
    return {...a, versionId};
  });
  for (const k of ['tag', 'digest', 'configDigest'] as const) assert.equal(c.image[k], i.image[k]);
  assert.equal(c.image.verifiedByEcrReadback, true);
  const zips = Object.fromEntries(kinds.map(kind => {
    const o = objects.find(x => x.name === kind)!;
    assert.equal(o.key, `scientific-v2/${kind === 'dispatcher' ? 'launching-dispatcher' : kind}/${o.sha256.slice(7)}.zip`);
    return [kind, {key: o.key, versionId: o.versionId, sha256Base64: Buffer.from(o.sha256.slice(7), 'hex').toString('base64')}];
  }));
  return {
    schemaVersion: '14B.adaptive-published-inputs.1' as const,
    verifiedAt: c.at, receiptHash: contentHash(Buffer.from(JSON.stringify(c))),
    objects, zips, image: structuredClone(i.image),
    freshness: 'HISTORICAL_PUBLICATION_ONLY' as const,
    requiresFreshAwsPreflight: true as const,
    deploymentAuthorized: false as const, financialEvidenceVerified: false as const,
    launchAuthorized: false as const,
  };
}
