import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission, Admission } from '../lib/durable-execution.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { submitExecution } from '../lib/execution-submission.js';

// This is one reviewed smoke, not a general launch CLI. No cloud calls in dry run.
async function main() {
  const execute = process.argv[2] === '--execute-approved-two-start-smoke';
  assert.ok(process.argv.length === 3 && (execute || process.argv[2] === '--dry-run'));
  const dir = resolve(__dirname, '../../artifacts/step14a/approval-packet-phr4vf');
  const packet = JSON.parse(readFileSync(resolve(dir, 'packet.json'), 'utf8'));
  const input = readFileSync(resolve(dir, 'scientific-input.json'));
  assert.equal(contentHash(input), 'sha256:6a171c80fdafbc8a1ec87a3279db2a3c5123a2fbbcbac263b55cc95e7fd1d5ba');
  assert.deepEqual(packet.work, { experimentId: 'step14b-smoke-20260910', taskClass: 'execution',
    configurationHash: 'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b' });
  assert.deepEqual(packet.envelope, { version: '14A.1', region: 'us-east-1', environment: 'dev',
    imageDigest: 'sha256:8876e1e0e60794f45bd7a49e1b2adb6c5584a29eb4075d84209837334383636d',
    maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000, maximumMicroUsd: 1000000 });
  assert.equal(packet.baseline_code_revision, '6d7b466af25e52d419254740b9fa75e9983b02d9');
  parseScientificBundle(input, packet.work, packet.baseline_code_revision);
  const now = Math.floor(Date.now() / 1000), estimate = estimateEnvelope(packet.envelope, packet.rates, now);
  assert.equal(estimate.reservedMicroUsd, 115120);
  assert.equal(estimate.envelopeHash, packet.estimate.envelopeHash);
  const month = new Date(now * 1000).toISOString().slice(0, 7);
  assert.equal(month, '2026-09');
  assert.equal(new Date((now + 900) * 1000).toISOString().slice(0, 7), month);
  console.log(JSON.stringify({ mode: execute ? 'approved-submit' : 'dry-run', experiment: packet.work.experimentId,
    reservedMicroUsd: estimate.reservedMicroUsd, totalStarts: 2, deadlineSeconds: 900 }));
  if (!execute) return;
  const account = process.env.ADAPTIVE_RHO_ACCOUNT_ID;
  assert.ok(account && /^[0-9]{12}$/.test(account));
  const options = { region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ddb = new DynamoDBClient(options), s3 = new S3Client(options), sfn = new SFNClient(options);
  try {
    const doc = DynamoDBDocumentClient.from(ddb);
    for (const pk of [`ADMISSION#${packet.work.experimentId}`, `EXPERIMENT#${packet.work.experimentId}`]) {
      const row = await doc.send(new GetCommand({ TableName: 'adaptive-rho-dev-control-metadata',
        Key: { pk, sk: pk.startsWith('ADMISSION#') ? 'STATE' : 'METADATA' }, ConsistentRead: true }));
      assert.equal(row.Item, undefined, 'smoke identity already used; inspect, never resubmit');
    }
    const admission: Admission = { work: packet.work, envelope: packet.envelope, rates: packet.rates,
      month, deadline: now + 900, clusterArn: `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution` };
    const result = await submitExecution(admission, input, packet.baseline_code_revision, now,
      new DurableAdmission(doc), new ArtifactTransport(s3, `adaptive-rho-dev-artifacts-${account}-us-east-1`), sfn);
    console.log(JSON.stringify({ submitted: true, experiment: packet.work.experimentId,
      inputSha256: result.input.sha256, deadlineEpochSeconds: admission.deadline }));
  } finally { ddb.destroy(); s3.destroy(); sfn.destroy(); }
}
main().catch(error => {
  // Never print SDK request bodies, credentials or task tokens; never retry here.
  console.error(JSON.stringify({ failed: true, errorType: error?.name ?? 'UnknownError',
    httpStatus: error?.$metadata?.httpStatusCode, requestId: error?.$metadata?.requestId,
    instruction: 'Inspect durable state before any retry; authorization failures stop cloud operations.' }));
  process.exitCode = 1;
});
