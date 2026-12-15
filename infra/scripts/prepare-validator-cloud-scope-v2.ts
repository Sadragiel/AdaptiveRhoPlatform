/** LOCAL ONLY. Generates 40 small candidates to freeze the first held-out context.
 * No AWS clients, training, Pollard Rho, publication or deployment. Never overwrite.
 * Settings bytes here must later be uploaded unchanged and bound by scope hash.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { encodeValidatorScopeV2 } from '../lib/scientific-validator-scope-config-v2.js';

const root = resolve(__dirname, '../..');
const source = join(root, 'artifacts/step14b/scientific-python-7d6b526b70ec4e4db1af07e788cec877');
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const frozen = read(join(root, 'artifacts/step14b/scientific-runtime-20260913/scope.json'));
assert.equal(contentHash(Buffer.from(JSON.stringify(frozen.configuration))), frozen.boundary.configurationHash);
assert.equal(frozen.boundary.campaign, 'v2-2052a968de7945709eff79a559fd1fe0');
assert.equal(frozen.configuration.purpose, 'technical-smoke-not-dissertation');
for (const item of frozen.configuration.sources) {
  assert.equal(contentHash(readFileSync(join(root, item.path))), item.sha256);
  assert.deepEqual(read(join(root, item.path)), item.configuration);
}
for (const entry of read(join(source, 'build-inventory.json'))) {
  const path = resolve(source, entry.path);
  assert.ok(path.startsWith(source + sep));
  assert.equal(contentHash(readFileSync(path)).slice(7), entry.sha256);
}
const publication = read(join(source, 'publication-verification.json'));
assert.equal(publication.linuxAmd64Digest, 'sha256:bc18c6443d03f410e09de682934b1484be75e82f452747f33297363d255235a3');
const campaign = frozen.boundary.campaign, config = frozen.boundary.configurationHash;
const out = join(root, 'artifacts/step14b/validator-cloud-' + randomUUID().replaceAll('-', ''));
mkdirSync(out); mkdirSync(join(out, 'settings'));
const save = (path: string, bytes: Uint8Array | string) => writeFileSync(join(out, path), bytes, { flag: 'wx' });
const settings: Record<string, any> = {};
const base = (index: number) => structuredClone(frozen.configuration.sources[index].configuration);
settings.generation = Object.assign(base(0), frozen.configuration.effectiveOverrides.generation,
  { experiment_id: campaign, output_root: 'artifacts/generation' });
settings.evaluation = Object.assign(base(1), { experiment_id: campaign, input_root: 'artifacts/generation',
  output_root: 'artifacts/evaluation', sample_counts: [64, 128], repeats: 2 });
settings.training = Object.assign(base(2), frozen.configuration.effectiveOverrides.training,
  { experiment_id: campaign, candidate_root: 'artifacts/generation', label_root: 'artifacts/evaluation', output_root: 'artifacts/training' });
save('settings/generation.json', JSON.stringify(settings.generation));
const command = (file: string, args: string[], cwd = out) => execFileSync(file, args, {
  cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 2e6, windowsHide: true,
  env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AWS_'))) });
// Image is the locally cached, published index. --pull never prevents downloads.
const containerName = 'scope-generation-' + randomUUID().replaceAll('-', '');
try { command('docker', ['run', '--rm', '--name', containerName, '--pull', 'never', '--platform', 'linux/amd64', '--network', 'none',
  '--read-only', '--cpus', '1', '--memory', '1g', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m', '--mount', `type=bind,source=${out},target=/work`,
  '--workdir', '/work', '--entrypoint', '/usr/share/dotnet/dotnet', publication.indexDigest,
  '/app/generator/AdaptiveRho.Cli.dll', 'generate-worker', '/work/settings/generation.json', '--workspace', '/work']);
} catch (error) {
  // A killed Docker client need not stop its container. Only stop our own name.
  try { command('docker', ['stop', '--time', '5', containerName]); } catch { /* May already be removed. */ }
  throw error;
}
// Independently validate shard checksums and every candidate using Python.
command(join(root, '.venv/Scripts/python.exe'), ['-c',
  "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from adaptive_rho.scientific_generation_worker_v2 import run;run(Path(sys.argv[2]),Path(sys.argv[2])/'settings/generation.json')",
  join(root, 'python'), out]);
const generated = join(out, 'artifacts/generation');
const confined = (name: string) => { const path = resolve(generated, name); assert.ok(path.startsWith(generated + sep)); return path; };
const manifest = read(join(generated, 'manifest.json'));
const held = manifest.entries.find((e: any) => read(confined(e.context_path)).split === 'test');
assert.ok(held, 'missing held-out context');
const candidates = readFileSync(confined(held.candidate_path), 'utf8').trim().split(/\r?\n/).map(s => JSON.parse(s));
const authored = candidates.find((c: any) => c.family === 'structured'); assert.ok(authored);
settings.selection = Object.assign(base(3), { experiment_id: campaign, candidate_root: 'artifacts/generation',
  model_root: 'artifacts/training', output_root: 'artifacts/selection', context_indices: [held.context_index],
  allowed_r: [8], hand_authored_candidate_ids: [authored.candidate_id], sample_counts: [64, 128],
  sample_repeats: 2, probe_steps: 32, probe_repeats: 2 });
settings.reduction = { schema_version: '2.0.0', experiment_id: campaign, configuration_hash: config, kind: 'cloud-two-process-smoke' };
const bytes: Record<string, Buffer> = Object.fromEntries(Object.entries(settings).map(([stage, value]) => [stage, Buffer.from(JSON.stringify(value))]));
for (const stage of Object.keys(bytes)) if (stage !== 'generation') save(`settings/${stage}.json`, bytes[stage]);
const trainingSourceHash = contentHash(Buffer.concat(['scorer.py', 'train.py'].map(name =>
  readFileSync(join(source, 'python/adaptive_rho/neural', name)))));
const images = Object.fromEntries(['generation','evaluation','training','selection','execution','reduction'].map(stage =>
  [stage, stage === 'execution' ? frozen.configuration.runtimeImages.execution : publication.linuxAmd64Digest]));
const scope = encodeValidatorScopeV2({ campaign, configuration_hash: config, images,
  settings: Object.fromEntries(Object.entries(bytes).map(([s,b]) => [s,b.toString('base64')])),
  settings_hashes: Object.fromEntries(Object.entries(bytes).map(([s,b]) => [s,contentHash(b)])),
  source_hash: trainingSourceHash, policy: 'multi_criteria', cloud_execution: true });
save('validator-scope.json', scope.bytes);
command(join(root, '.venv/Scripts/python.exe'), ['-c',
  "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes;load_scope_bytes(Path(sys.argv[2]).read_bytes(),sys.argv[3])",
  join(root, 'python'), join(out, 'validator-scope.json'), scope.hash]);
// Docker context intentionally excludes generated candidate data and settings copies.
mkdirSync(join(out, 'package'));
cpSync(join(root, 'python/adaptive_rho'), join(out, 'package/python/adaptive_rho'), {
  recursive: true, filter: path => !path.split(/[\\/]/).includes('__pycache__') && !path.endsWith('.pyc') });
writeFileSync(join(out, 'package/validator-scope.json'), scope.bytes, { flag: 'wx' });
save('package/Dockerfile', 'FROM adaptive-rho-validator:locked-runtime-20260914@sha256:0dbb75193281f727f871f90285e662b925fe424f15956fbf3834dbc4477ac039\nCOPY python/adaptive_rho /app/python/adaptive_rho\nCOPY validator-scope.json /app/validator-scope.json\n');
const report = { campaign, configurationHash: config, scopeHash: scope.hash, images, trainingSourceHash,
  heldOut: held.context_index, authoredCandidate: authored.candidate_id,
  candidateRows: manifest.candidate_rows, settingsHashes: Object.fromEntries(Object.entries(bytes).map(([s,b]) => [s,contentHash(b)])),
  scopeMode: 'cloud', generationEvidence: 'local-container-only', awsCalls: 0, published: false,
  launchAuthorized: false, note: 'Runtime configuration plus explicit stage settings bound by scopeHash; not dissertation results.' };
save('preparation.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ out, ...report }, null, 2));
