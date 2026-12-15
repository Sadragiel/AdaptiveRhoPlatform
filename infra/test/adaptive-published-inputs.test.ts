import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {adoptAdaptivePublishedInputs as adopt, type AdaptivePublicationInput} from '../lib/adaptive-published-inputs.js';

const root = resolve(__dirname, '../../artifacts/step14b');
const dir = join(root, 'adaptive-upstream-publication-20260917/readback-a8a60306-4279-47e1-9866-2f0ab058e329');
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
function fixture(): AdaptivePublicationInput {
  const complete = read(join(dir, 'complete.json'));
  const approved = read(join(root, 'adaptive-upstream-publication-preflight-3bae0320-1e50-4c5a-a90b-5015b6ab242c/local-pins.json')).objects;
  return {complete, approved,
    image: {tag: 'step14b-adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03',
      digest: 'sha256:ac673a8075167f3acb07ada0a80f2664d29c658d68f3640dd3fd0251231a8548',
      configDigest: 'sha256:c369a68b8a99b270c804c152605bc8f019c4f89c4124820c98c55727817091fd'},
    sourceBytes: Object.fromEntries(approved.map((o: any) => [o.name, readFileSync(join(root, o.file))])),
    downloaded: Object.fromEntries(approved.map((o: any) => {
      const metadata = read(join(dir, readdirSync(dir).filter(n => n.startsWith(o.name + '-download-') && n.endsWith('.json'))[0]));
      return [o.name, {versionId: metadata.version_id, bytes: readFileSync(join(dir, metadata.file))}];
    })),
  };
}
test('real ten immutable publication receipts become inputs, not authorization', () => {
  const f = fixture(), p = adopt(f);
  assert.equal(p.objects.length, 10); assert.equal(Object.keys(p.zips).length, 3);
  assert.equal(p.zips.controller.versionId, 'ScIUYi78RpmbecxI40koUsDjb4CZlyqp');
  assert.equal(p.requiresFreshAwsPreflight, true); assert.equal(p.deploymentAuthorized, false);
  assert.equal(p.launchAuthorized, false); assert.equal(p.financialEvidenceVerified, false);
});
const bad: Record<string, (i: AdaptivePublicationInput) => void> = {
  intentOnly: i => delete i.complete.verified[0].verifiedByExactVersionRead,
  wrongVersion: i => i.complete.verified[0].version_id = 'aDifferentVersion',
  missingVersion: i => i.complete.verified[0].version_id = 'PENDING',
  duplicate: i => i.complete.verified[1] = i.complete.verified[0],
  extra: i => i.complete.verified.push(i.complete.verified[0]),
  substitutedKey: i => i.complete.verified[0].key += '/other',
  changedLocalBytes: i => i.sourceBytes.controller = Buffer.from('wrong'),
  changedS3Bytes: i => i.downloaded.controller.bytes = Buffer.from('wrong'),
  wrongDigest: i => i.complete.image.digest = 'sha256:' + '0'.repeat(64),
  imageUnverified: i => i.complete.image.verifiedByEcrReadback = false,
  deployed: i => i.complete.deployed = true,
  overwritten: i => i.complete.overwrites = 1,
  unsafePath: i => i.approved[0].file = '../outside',
};
for (const [name, edit] of Object.entries(bad)) test('refuses ' + name, () => {
  const f = fixture(); edit(f); assert.throws(() => adopt(f));
});
