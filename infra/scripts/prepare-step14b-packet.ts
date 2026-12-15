import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { estimateEnvelope, ExecutionEnvelope, RateSnapshot } from '../lib/execution-envelope.js';
async function main() {
  const [buildDirectory, reviewPath] = process.argv.slice(2);
  if (!buildDirectory || !reviewPath) throw new Error('reviewed image build and template report required');
  const root = resolve('..'), build = resolve(buildDirectory);
  const review = JSON.parse(await readFile(reviewPath, 'utf8'));
  assert.equal(review.status, 'OFFLINE_REVIEW_PASSED_NOT_LIVE_IAM_VALIDATION');
  const runtime = JSON.parse(await readFile(join(build, 'runtime.json'), 'utf8'));
  const imageDigest = (await readFile(join(build, 'image-id.txt'), 'utf8')).trim();
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const work = { experimentId: 'step14b-smoke-20260910', taskClass: 'execution' as const,
    configurationHash: JSON.parse(policy.toString()).configuration_hash };
  const input = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: work.experimentId,
    configuration_hash: work.configurationHash, code_revision: runtime.code_revision,
    context: { base64: context.toString('base64'), sha256: contentHash(context) },
    policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
    settings: { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 } }));
  parseScientificBundle(input, work, runtime.code_revision);
  const rates: RateSnapshot = { id: 'aws-public-us-east-1-linux-x86-20260910-rounded-up-v1',
    validUntilEpochSeconds: Date.UTC(2026, 8, 17) / 1000, cpuMicroUsdPerSecond: 12,
    memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 };
  const envelope: ExecutionEnvelope = { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest,
    maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000, maximumMicroUsd: 1000000 };
  const estimate = estimateEnvelope(envelope, rates, Math.floor(Date.now() / 1000));
  const output = await mkdtemp(join(root, 'artifacts/step14a/approval-packet-'));
  await writeFile(join(output, 'scientific-input.json'), input, { flag: 'wx' });
  const packet = { schema_version: '14A.1', status: 'PROPOSAL_REQUIRES_SEPARATE_14B_AUTHORIZATION',
    generated_at: new Date().toISOString(), aws_calls: false, work, input_sha256: contentHash(input),
    input_bytes: input.length, context_sha256: contentHash(context), policy_sha256: contentHash(policy),
    worker_dll_sha256: runtime.worker_dll_sha256, baseline_code_revision: runtime.code_revision,
    revision_caveat: 'Platform is untracked; baseline Git commit is not the full build identity. Use image and artifact hashes.',
    template_sha256: review.template_sha256, resource_count: review.resource_count,
    resources: review.resources, envelope, rates, estimate,
    workload: { partitions: 2, total_walks: 512, distinguished_bits: 3, max_segment_steps: 1024,
      mathematical_process_timeout_seconds: 60, experiment_deadline_seconds_from_submission: 900,
      expected_discrete_log: '203', purpose: 'correctness smoke only; reused train fixture, not dissertation evaluation' },
    pricing_sources: [
      { url: 'https://aws.amazon.com/fargate/pricing/', checked: '2026-09-10',
        region: 'us-east-1', cpu_usd_per_vcpu_second: '0.000011244', memory_usd_per_gib_second: '0.000001235' },
      { url: 'https://aws.amazon.com/vpc/pricing/', checked: '2026-09-10', ipv4_usd_per_address_hour: '0.005' },
      { url: 'https://aws.amazon.com/cloudwatch/pricing/', checked: '2026-09-10',
        note: 'Four standard metric alarms: illustrative list-price total $0.40/month before free allowances; logs and other services separate.' }
    ],
    financial_caveat: 'Reservation is an estimate, not an AWS invoice cap. Fresh account-wide spend, Step13 financial follow-up, tax, background services and emergency-stop health must be checked before approval.',
    prohibited: ['staging', 'Spot tasks', 'main experiment', 'pilot 14.5', 'extra task starts', 'NAT Gateway', 'ECS Service', 'mutable image tags'],
    preflight_required: ['non-root caller', 'effective On-Demand quota >= 2 vCPU', 'Lambda reserved concurrency headroom',
      'reviewed VPC/public subnet routes and DNS', 'current budget spend and notifications', 'effective IAM simulation',
      'ECR published digest equals tested image', 'healthy independent watchdog', 'confirmed emergency email subscription',
      'zero unaccounted dev tasks; global slot ledger consistent', 'no conflicting previous smoke experiment ID'] };
  await writeFile(join(output, 'packet.json'), JSON.stringify(packet, null, 2), { flag: 'wx' });
  console.log(`STEP14B_PACKET_PREPARED ${output} input=${packet.input_sha256} reserve=${estimate.reservedMicroUsd}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
