import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { App } from 'aws-cdk-lib';
import { DeliveryProbeStack } from '../lib/delivery-probe-stack.js';
import { DeliveryProbePlan, probePlanHash } from '../lib/delivery-probe.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';

// Local proposal/synthesis only. No AWS clients, deployment or launch mode.
async function main() {
  assert.equal(process.argv.length, 2, 'no arguments accepted');
  const root = resolve(__dirname, '../..');
  const prior = JSON.parse(await readFile(join(root, 'artifacts/step14b/home-packet-20260911/packet.json'), 'utf8'));
  const oldInput = await readFile(join(root, 'artifacts/step14b/home-packet-20260911/scientific-input.json'));
  assert.equal(contentHash(oldInput), 'sha256:8d200a01d0e8a80e7feb7b3299be4d3c2271dc80c279a7f452b3b3d62263ae9a');
  const build = join(root, 'artifacts/step14a/image-59170039d56c484b9e1da0ce206138d0');
  const digest = 'sha256:2621aacf8271500190ad427c0bf30f77f61a90226b6dc2f04cbc2fad5c8fc185';
  assert.equal((await readFile(join(build, 'image-id.txt'), 'utf8')).trim(), digest);
  assert.equal(contentHash(await readFile(join(build, 'worker/AdaptiveRho.Worker.dll'))), prior.worker_dll_sha256);
  assert.equal(JSON.parse(await readFile(join(build, 'runtime.json'), 'utf8')).interruption_test, undefined);
  const now = Math.floor(Date.now() / 1000), suffix = randomUUID().slice(0, 8);
  const experimentId = `step14b-delivery-${new Date(now * 1000).toISOString().slice(0, 10).replaceAll('-', '')}-${suffix}`;
  const work = { ...prior.work, experimentId }, bundle = JSON.parse(oldInput.toString());
  bundle.experiment_id = experimentId;
  const input = Buffer.from(JSON.stringify(bundle));
  parseScientificBundle(input, work, prior.baseline_code_revision);
  const envelope = { ...prior.envelope, imageDigest: digest };
  assert.equal(envelope.maxTaskStarts, 2); assert.equal(envelope.maxConcurrentTasks, 2);
  const estimate = estimateEnvelope(envelope, prior.rates, now);
  const plan: DeliveryProbePlan = { version: '14B.delivery.1', experimentId,
    configurationHash: work.configurationHash, imageDigest: digest, expiresAt: now + 3600 };
  const output = join(root, 'artifacts/step14b', experimentId);
  await mkdir(output); // Never rewrite an old or partially created proposal.
  const packet = { schema_version: '14B.delivery-proposal.1', status: 'NOT_AUTHORIZED_NOT_SUBMITTED',
    prepared_at: now, work, input_sha256: contentHash(input), input_bytes: input.length,
    baseline_code_revision: prior.baseline_code_revision, revision_caveat: prior.revision_caveat,
    worker_dll_sha256: prior.worker_dll_sha256, expected_task_revision: 7, envelope,
    rates: prior.rates, estimate, workload: prior.workload, probe_plan: plan, probe_plan_hash: probePlanHash(plan),
    pricing_note: 'Unexpired historical rate snapshot only; fresh financial/pricing gate required before live approval.',
    readiness: 'Local proposal only. Live driver, IAM invocation/read scope and change-set approval still required.',
    required_launch_by: plan.expiresAt - 900, prohibited: prior.prohibited };
  await writeFile(join(output, 'scientific-input.json'), input, { flag: 'wx' });
  await writeFile(join(output, 'packet.json'), JSON.stringify(packet, null, 2), { flag: 'wx' });
  const app = new App({ outdir: join(output, 'probe-synth') });
  new DeliveryProbeStack(app, 'AdaptiveRhoPlatform-dev-DeliveryProbe', { env: { region: 'us-east-1' }, plan });
  app.synth();
  console.log(JSON.stringify({ output, experimentId, expiresAt: plan.expiresAt,
    packet_sha256: contentHash(await readFile(join(output, 'packet.json'))),
    input_sha256: contentHash(input), reserved_micro_usd: estimate.reservedMicroUsd,
    aws_calls: false, submission: false }));
}
main().catch(() => { console.error('Local delivery proposal preparation failed; preserve partial output.'); process.exitCode = 1; });
