import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificStagesV2, scientificWorkKeyV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';
import { inspectScientificInputsV2, parseStageManifestV2 } from '../lib/scientific-stage-inputs-v2.js';
import { materializeScientificInputsV2 } from '../lib/scientific-materializer-v2.js';
import { publishScientificResultV2 } from '../lib/scientific-result-publisher-v2.js';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
function fixture() {
  const id = 'v2-fixture', hash = `sha256:${'a'.repeat(64)}`, image = `sha256:${'b'.repeat(64)}`;
  const objects = new Map<string, Uint8Array>(), refs: StageArtifactV2[] = [];
  for (const stage of scientificStagesV2.slice(0, 3)) {
    const prefix = scientificWorkKeyV2(id, hash, stage);
    const names = stage === 'training' ? ['manifest.json', 'accepted-model.onnx', 'dataset-metadata.json', 'v2-training-lineage.json'] : ['manifest.json'];
    const files = names.map(path => { const bytes = Buffer.from(path), sha = contentHash(bytes), key = `${prefix}/objects/${sha.slice(7)}`;
      objects.set(key, bytes); return { path, sha256: sha, key, version_id: 'file-v1', bytes: bytes.length }; });
    const bytes = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage, experiment_id: id, configuration_hash: hash,
      image_digest: image, dependencies: [...refs], files }));
    const ref = { stage, experiment_id: id, configuration_hash: hash, key: `${prefix}/manifest.json`, version_id: 'manifest-v1', sha256: contentHash(bytes) };
    refs.push(ref); objects.set(ref.key, bytes);
  }
  let reads = 0, cancelled = false, changed = false;
  const snapshot: any = { registration: { campaignId: id, configurationHash: hash,
    envelope: { stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: image }])) } },
    state: { cancelled: false, deadline: 100 }, revision: 1, digest: 'fixed', canonical: 'fixed' };
  const ports = { campaign: { async inspect() { return { ...snapshot, revision: changed && reads ? 2 : 1,
    state: { ...snapshot.state, cancelled: cancelled && reads > 0 } }; } },
    async completed(_id: string, stage: string) { return refs.find(r => r.stage === stage)!; },
    async read(key: string, version: string) { reads++; assert.ok(['manifest-v1', 'file-v1'].includes(version)); return objects.get(key)!; } };
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'selection', experiment_id: id, configuration_hash: hash,
    dependencies: refs, task_token: 'synthetic-secret' });
  return { ports, body, refs, objects, image, cancel: () => { cancelled = true; }, change: () => { changed = true; } };
}
test('materialization copies verified bytes into separate immutable attempt directories', async () => {
  const f = fixture(), base = await mkdtemp(join(tmpdir(), 'rho-materializer-'));
  const a = await materializeScientificInputsV2(base, f.body, 'selection', f.ports, new AbortController().signal, () => 1);
  const b = await materializeScientificInputsV2(base, f.body, 'selection', f.ports, new AbortController().signal, () => 1);
  assert.notEqual(a.workspace, b.workspace);
  assert.equal(await readFile(join(a.workspace, 'artifacts/training/accepted-model.onnx'), 'utf8'), 'accepted-model.onnx');
  assert.ok(!(await readFile(join(a.workspace, 'inputs-ready.json'), 'utf8')).includes('synthetic-secret'));
});

test('materializer caches S3 bytes but rechecks every completion and campaign snapshot', async () => {
 const f=fixture(),base=await mkdtemp(join(tmpdir(),'rho-materializer-volume-'));
 let reads=0,completed=0,inspects=0;
 const read=f.ports.read,completion=f.ports.completed,inspect=f.ports.campaign.inspect;
 f.ports.read=async (...args)=>{reads++;return read(...args);};
 f.ports.completed=async (...args)=>{completed++;return completion(...args);};
 f.ports.campaign.inspect=async ()=>{inspects++;return inspect();};
 await materializeScientificInputsV2(base,f.body,'selection',f.ports,new AbortController().signal,()=>1);
 // Three outer manifests and six payload objects; second proof uses cache.
 assert.equal(reads,9);assert.equal(completed,12);assert.equal(inspects,4);
});
test('corrupt or aborted input materialization creates no workspace', async () => {
  const base = await mkdtemp(join(tmpdir(), 'rho-materializer-')), f = fixture();
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(materializeScientificInputsV2(base, f.body, 'selection', f.ports, aborted.signal, () => 1));
  f.objects.set([...f.objects.keys()][0], Buffer.from('corrupt'));
  await assert.rejects(materializeScientificInputsV2(base, f.body, 'selection', f.ports, new AbortController().signal, () => 1));
  assert.deepEqual(await readdir(base), []);
});
test('campaign cancellation after copying prevents a ready receipt', async () => {
  const base = await mkdtemp(join(tmpdir(), 'rho-materializer-')), f = fixture();
  const inspect = f.ports.campaign.inspect; let calls = 0;
  f.ports.campaign.inspect = async () => { if (++calls === 3) f.cancel(); return inspect(); };
  await assert.rejects(materializeScientificInputsV2(base, f.body, 'selection', f.ports, new AbortController().signal, () => 1));
  const entries = await readdir(base); assert.equal(entries.length, 1);
  await assert.rejects(readFile(join(base, entries[0], 'inputs-ready.json')));
});
test('readiness verifies accepted ancestry and every exact-version file without exposing callback token', async () => {
  const f = fixture(); const proof = await inspectScientificInputsV2(f.body, 'selection', f.ports, () => 1);
  assert.equal(proof.manifests.length, 3); assert.ok(proof.totalBytes > 0);
  assert.ok(!JSON.stringify(proof).includes('synthetic-secret')); assert.ok(Object.isFrozen(proof.manifests[0].files));
});
test('cancel or revision change during reads refuses point-in-time proof', async () => {
  for (const kind of ['cancel', 'change'] as const) { const f = fixture(); f[kind]();
    await assert.rejects(inspectScientificInputsV2(f.body, 'selection', f.ports, () => 1)); }
});
test('corrupt bytes and unaccepted model versions fail closed', async () => {
  const f = fixture(); const key = [...f.objects.keys()].find(k => k.includes('/objects/'))!;
  f.objects.set(key, Buffer.from('corrupt'));
  await assert.rejects(inspectScientificInputsV2(f.body, 'selection', f.ports, () => 1), /content mismatch/);
  const g = fixture(); g.ports.completed = async () => ({ ...g.refs[0], version_id: 'other' });
  await assert.rejects(inspectScientificInputsV2(g.body, 'selection', g.ports, () => 1), /accepted completion/);
});
test('manifest rejects traversal, omitted model files and wrong image even when outer hash matches', () => {
  const f = fixture(), ref = f.refs[2];
  for (const mutate of [(m: any) => { m.files[0].path = '../escape'; }, (m: any) => { m.files.pop(); },
    (m: any) => { m.image_digest = `sha256:${'c'.repeat(64)}`; }]) {
    const m = JSON.parse(Buffer.from(f.objects.get(ref.key)!).toString()); mutate(m);
    const bytes = Buffer.from(JSON.stringify(m));
    assert.throws(() => parseStageManifestV2(bytes, { ...ref, sha256: contentHash(bytes) }, f.image, f.refs.slice(0, 2)));
  }
});
test('pilot manifest requires its explicit receipt without weakening legacy training',()=>{
  const f=fixture(),ref=f.refs[2],legacy=JSON.parse(Buffer.from(f.objects.get(ref.key)!).toString());
  const pilot=structuredClone(legacy);
  pilot.files=pilot.files.filter((x:any)=>x.path!=='v2-training-lineage.json');
  const receipt=Buffer.from('{}'),sha=contentHash(receipt),prefix=scientificWorkKeyV2(ref.experiment_id,ref.configuration_hash,'training');
  pilot.files.push({path:'pilot-stage-receipt.json',key:`${prefix}/objects/${sha.slice(7)}`,version_id:'file-v1',sha256:sha,bytes:receipt.length});
  const bytes=Buffer.from(JSON.stringify(pilot));
  assert.equal(parseStageManifestV2(bytes,{...ref,sha256:contentHash(bytes)},f.image,f.refs.slice(0,2)).files.length,pilot.files.length);
  pilot.files=pilot.files.filter((x:any)=>x.path!=='pilot-stage-receipt.json');
  const missing=Buffer.from(JSON.stringify(pilot));
  assert.throws(()=>parseStageManifestV2(missing,{...ref,sha256:contentHash(missing)},f.image,f.refs.slice(0,2)),/required/);
});

test('scientific pilot reduction publishes its exact report and immutable receipt', async () => {
  const f = fixture(), stage = 'reduction';
  const experiment_id = 'v2-pilot-report-qualification';
  const configuration_hash = f.refs[0].configuration_hash;
  const prefix = scientificWorkKeyV2(experiment_id, configuration_hash, stage);
  const dependencies = scientificStagesV2.slice(0, -1).map(s => ({
    stage: s, experiment_id, configuration_hash,
    key: scientificWorkKeyV2(experiment_id, configuration_hash, s) + '/manifest.json',
    version_id: 'manifest-version', sha256: f.refs[0].sha256,
  }));
  const replay = process.env.PILOT_REHEARSAL_REDUCTION;
  const report = replay ? await readFile(join(replay, 'report.json')) : Buffer.from('{"schema_version":"pilot-result-bundle.1"}');
  const inner = Buffer.from(JSON.stringify({
    schema_version: 'pilot-result-manifest.1', report_sha256: contentHash(report),
    primary_units: 80, ablation_units: 8, independently_solved: 88, acceptance_required: true,
  }));
  const receipt = Buffer.from(JSON.stringify({
    schema_version: 'pilot-reduction-receipt.1', stage, experiment_id, host_acceptance_required: true,
    outputs: {'manifest.json': contentHash(inner), 'report.json': contentHash(report)},
  }));
  const input = [
    { path: 'manifest.json', bytes: inner }, { path: 'report.json', bytes: report },
    { path: 'pilot-stage-receipt.json', bytes: receipt },
  ];
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: stage, experiment_id, configuration_hash,
    dependencies, task_token: 'synthetic-test-token' });
  const saved = new Map<string, Uint8Array>();
  const ports = {
    async guard() {},
    async putIfAbsent(key: string, bytes: Uint8Array) {
      assert(!saved.has(key));
      saved.set(key, bytes);
      return 'immutable-version';
    },
    async read(key: string, version: string) {
      assert.equal(version, 'immutable-version');
      return saved.get(key)!;
    },
  };
  const signal = new AbortController().signal;
  for (const invalid of [input.slice(0, 1), input.slice(1),
    [...input, { path: 'result.json', bytes: report }]]) {
    await assert.rejects(publishScientificResultV2(body, stage, f.image, invalid, ports, signal));
    assert.equal(saved.size, 0);
  }
  const ref = await publishScientificResultV2(body, stage, f.image, input, ports, signal);
  assert.equal(ref.key, prefix + '/manifest.json');
  const manifest = parseStageManifestV2(saved.get(ref.key)!, ref, f.image, dependencies);
  assert.deepEqual(manifest.files.map(file => file.path), input.map(file => file.path));
  assert.equal(saved.size, input.length + 1);
});

