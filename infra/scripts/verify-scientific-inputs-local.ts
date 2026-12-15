import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, sep } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificStagesV2, scientificWorkKeyV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';
import { inspectScientificInputsV2 } from '../lib/scientific-stage-inputs-v2.js';
import { materializeScientificInputsV2 } from '../lib/scientific-materializer-v2.js';

async function main() {
  const [runId, mode] = process.argv.slice(2);
  assert.ok(process.argv.length === 3 || (process.argv.length === 4 && mode === '--train'));
  assert.match(runId, /^[a-f0-9]{32}$/);
  const root = resolve(__dirname, '../../artifacts/step14b', `scientific-v2-${runId}`);
  const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
  const confined = (base: string, relative: string) => {
    const p = resolve(base, relative); assert.ok(p.startsWith(base + sep)); return p;
  };
  const id = `v2-${runId}`, config = readJson(resolve(root, 'generation.json')).configuration_hash;
  // Image/accepted-record/version ports below are explicit local test doubles.
  // Actual files are from the real scientific run. No claim that host output
  // was produced by this synthetic image or uploaded to S3.
  const image = `sha256:${'0'.repeat(64)}`;
  const objects = new Map<string, Uint8Array>(), refs: StageArtifactV2[] = [];
  let verified = 0;
  for (const stage of scientificStagesV2) {
    const body = JSON.stringify({ schema_version: '2.0.0', task_class: stage, experiment_id: id,
      configuration_hash: config, dependencies: refs, task_token: 'local-synthetic-token' });
    const snapshot: any = { registration: { campaignId: id, configurationHash: config,
      envelope: { stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: image }])) } },
      state: { cancelled: false, deadline: 2 }, revision: 1, digest: 'local-double', canonical: 'local-double' };
    const ports = {
      campaign: { async inspect() { return snapshot; } },
      async completed(_id: string, s: string) { return refs.find(r => r.stage === s)!; },
      async read(key: string, version: string) { assert.equal(version, 'local-v1'); const bytes = objects.get(key); assert.ok(bytes); return bytes; },
    };
    const proof = await inspectScientificInputsV2(body, stage, ports, () => 1);
    if (stage === 'training' && mode === '--train') {
      const project = resolve(__dirname, '../..');
      const prepared = await materializeScientificInputsV2(resolve(project, 'artifacts/step14b'), body, stage, ports,
        new AbortController().signal, () => 1);
      const settings = readJson(resolve(project, 'configs/neural/step08-calibration.json'));
      Object.assign(settings, { experiment_id: id, candidate_root: 'artifacts/generation', label_root: 'artifacts/evaluation',
        output_root: 'artifacts/training', hidden_size: 8, epochs: 2, patience: 2, top_k: 1 });
      const configPath = resolve(prepared.workspace, 'training.json');
      writeFileSync(configPath, JSON.stringify(settings), { flag: 'wx' });
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AWS_')));
      Object.assign(env, { PYTHONPATH: resolve(project, 'python'), OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', CUDA_VISIBLE_DEVICES: '' });
      const output = execFileSync(resolve(project, '.venv/Scripts/python.exe'), ['-m', 'adaptive_rho.scientific_training_worker_v2',
        '--workspace', prepared.workspace, '--configuration', configPath], { cwd: prepared.workspace, env, timeout: 90000, encoding: 'utf8', maxBuffer: 1048576 });
      const receipt = JSON.parse(output);
      assert.equal(receipt.experiment_id, id); assert.equal(receipt.validation.seeds, 3);
      assert.equal(receipt.model_sha256, contentHash(readFileSync(resolve(prepared.workspace, 'artifacts/training/accepted-model.onnx'))));
      writeFileSync(resolve(prepared.workspace, 'verification.json'), JSON.stringify({ receipt, cloudPorts: 'explicit doubles', awsCalls: 0 }), { flag: 'wx' });
      console.log(JSON.stringify({ materializedTraining: 'PASS', workspace: prepared.workspace, seeds: 3, awsCalls: 0 }));
    }
    assert.equal(proof.manifests.length, refs.length); verified += proof.totalBytes;
    const checkpoint = readJson(resolve(root, `${stage}.json`));
    assert.equal(checkpoint.configuration_hash, config);
    const out = confined(root, checkpoint.output), prefix = scientificWorkKeyV2(id, config, stage);
    const files = checkpoint.files.map((f: any) => {
      const file = confined(out, f.path), bytes = readFileSync(file);
      assert.equal(statSync(file).size, f.bytes); assert.equal(contentHash(bytes), f.sha256);
      const key = `${prefix}/objects/${f.sha256.slice(7)}`; objects.set(key, bytes);
      return { ...f, key, version_id: 'local-v1' };
    });
    const manifest = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage, experiment_id: id,
      configuration_hash: config, image_digest: image, dependencies: [...refs], files }));
    const ref = { stage, experiment_id: id, configuration_hash: config, key: `${prefix}/manifest.json`, version_id: 'local-v1', sha256: contentHash(manifest) };
    objects.set(ref.key, manifest); refs.push(ref);
  }
  console.log(JSON.stringify({ stagesChecked: 6, cumulativeVerifiedInputBytes: verified, sourceRun: runId,
    cloudPorts: 'explicit doubles', awsCalls: 0 }));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
