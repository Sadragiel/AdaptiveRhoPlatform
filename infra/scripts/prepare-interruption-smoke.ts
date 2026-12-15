import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';

// Local-only proposal builder. No AWS clients, credentials, or launch mode.
async function main() {
  assert.equal(process.argv.length, 2);
  const root = resolve(__dirname, '../..');
  const old = join(root, 'artifacts/step14a/approval-packet-phr4vf');
  const previous = JSON.parse(await readFile(join(old, 'packet.json'), 'utf8'));
  const oldInput = await readFile(join(old, 'scientific-input.json'));
  assert.equal(contentHash(oldInput), 'sha256:6a171c80fdafbc8a1ec87a3279db2a3c5123a2fbbcbac263b55cc95e7fd1d5ba');
  const build = join(root, 'artifacts/step14a/image-59170039d56c484b9e1da0ce206138d0');
  const digest = 'sha256:2621aacf8271500190ad427c0bf30f77f61a90226b6dc2f04cbc2fad5c8fc185';
  assert.equal((await readFile(join(build, 'image-id.txt'), 'utf8')).trim(), digest);
  assert.equal(contentHash(await readFile(join(build, 'worker.cjs'))),
    'sha256:ee00ba33195239fccc0d18666d2889364a45d8e0994e1be6c23e9fbc7ba346af');
  assert.equal(contentHash(await readFile(join(build, 'worker/AdaptiveRho.Worker.dll'))), 'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18');
  const id = 'step14b-interrupt-20260911';
  const work = { ...previous.work, experimentId: id };
  const bundle = JSON.parse(oldInput.toString());
  bundle.experiment_id = id;
  const input = Buffer.from(JSON.stringify(bundle));
  parseScientificBundle(input, work, previous.baseline_code_revision);
  assert.deepEqual(bundle.settings, { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 });
  const envelope = { ...previous.envelope, imageDigest: digest, maxTaskStarts: 3 };
  const estimate = estimateEnvelope(envelope, previous.rates, Math.floor(Date.now() / 1000));
  assert.equal(estimate.reservedMicroUsd, 122680);
  const packet = { schema_version: '14B.diagnostic.1', status: 'PROPOSAL_NOT_LAUNCH_AUTHORIZATION',
    aws_calls: false, work, input_sha256: contentHash(input), input_bytes: input.length,
    baseline_code_revision: previous.baseline_code_revision, revision_caveat: previous.revision_caveat,
    worker_dll_sha256: 'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18', envelope, rates: previous.rates, estimate,
    expected_task_family: 'adaptive-rho-dev-worker', expected_task_revision: 5,
    workload: previous.workload, pricing_sources: previous.pricing_sources,
    pricing_note: 'Reused unexpired reviewed rate snapshot; refresh live prices/financial gate before launch.',
    financial_caveat: previous.financial_caveat,
    deployment_evidence: 'docs/verification/STEP14B_HOME_IMAGE_DEPLOYED.md',
    prohibited: previous.prohibited, preflight_required: previous.preflight_required };
  const output = join(root, 'artifacts/step14b/interrupt-packet-20260911');
  await mkdir(output); // Fail on reuse; preserve immutable evidence.
  await writeFile(join(output, 'scientific-input.json'), input, { flag: 'wx' });
  await writeFile(join(output, 'packet.json'), JSON.stringify(packet, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ status: 'LOCAL_PROPOSAL_PREPARED', output, input_sha256: packet.input_sha256,
    envelope_hash: estimate.envelopeHash, reserved_micro_usd: estimate.reservedMicroUsd, aws_calls: false }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
