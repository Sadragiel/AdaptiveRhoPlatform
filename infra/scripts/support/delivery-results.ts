import assert from 'node:assert/strict';
import { WorkIdentity, contentHash, workKey } from '../../lib/cloud-worker-contract.js';
import { ArtifactReference } from '../../lib/cloud-worker-transports.js';
export interface DeliveryResultScope {
  work: WorkIdentity; imageDigest: string; inputSha256: string; codeRevision: string;
  contextSha256: string; policySha256: string; expectedDiscreteLog: string;
}
type Reader = (work: WorkIdentity, ref: ArtifactReference) => Promise<Uint8Array>;
/** Independently verifies every referenced byte, even with a test/injected reader.
 * No writes and no trust in a workflow's SUCCEEDED status alone.
 */
export async function verifyDeliveryResults(scope: DeliveryResultScope, workflowOutput: string, read: Reader): Promise<void> {
  assert.ok(typeof workflowOutput === 'string' && Buffer.byteLength(workflowOutput) <= 16384);
  for (const hash of [scope.imageDigest, scope.inputSha256, scope.contextSha256, scope.policySha256])
    assert.match(hash, /^sha256:[a-f0-9]{64}$/);
  assert.match(scope.codeRevision, /^[a-f0-9]{40}$/); assert.match(scope.expectedDiscreteLog, /^[0-9]+$/);
  const output = JSON.parse(workflowOutput);
  assert.equal(output.schema_version, '1.0.0');
  assert.equal(output.experiment_id, scope.work.experimentId); assert.equal(output.configuration_hash, scope.work.configurationHash);
  async function object(ref: ArtifactReference) {
    assert.match(ref?.sha256, /^sha256:[a-f0-9]{64}$/);
    assert.equal(ref.key, `${workKey(scope.work)}/objects/${ref.sha256.slice(7)}`);
    assert.ok(typeof ref.versionId === 'string' && ref.versionId.length > 0 && ref.versionId !== 'null');
    assert.ok(Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= 16*1024*1024);
    const bytes = await read(scope.work, ref);
    assert.equal(bytes.length, ref.bytes); assert.equal(contentHash(bytes), ref.sha256);
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  }
  function identity(row: any) {
    assert.equal(row.schema_version, '14A.1'); assert.equal(row.experiment_id, scope.work.experimentId);
    assert.equal(row.configuration_hash, scope.work.configurationHash); assert.equal(row.image_digest, scope.imageDigest);
    assert.equal(row.code_revision, scope.codeRevision); assert.equal(row.input_sha256, scope.inputSha256);
    assert.equal(row.context_sha256, scope.contextSha256); assert.equal(row.policy_sha256, scope.policySha256);
  }
  const aggregate = await object(output.artifact); identity(aggregate);
  assert.equal(aggregate.verified, true); assert.equal(aggregate.discrete_log, scope.expectedDiscreteLog);
  assert.ok(Array.isArray(aggregate.partitions) && aggregate.partitions.length === 2);
  assert.notEqual(aggregate.partitions[0].sha256, aggregate.partitions[1].sha256);
  let solutions = 0;
  for (let i = 0; i < 2; i++) {
    const part = await object(aggregate.partitions[i]); identity(part); assert.equal(part.partition_index, i);
    function embedded(name: string) {
      const f = part.files?.[name]; assert.equal(typeof f?.base64, 'string');
      const bytes = Buffer.from(f.base64, 'base64'); assert.equal(bytes.toString('base64'), f.base64);
      assert.equal(contentHash(bytes), f.sha256); return { bytes, value: JSON.parse(bytes.toString('utf8')) };
    }
    const result = embedded('result.json'), manifest = embedded('manifest.json');
    assert.equal(manifest.value.complete, true); assert.equal(manifest.value.runner_version, 'step14a.1');
    assert.equal(manifest.value.result_sha256, contentHash(result.bytes));
    assert.equal(manifest.value.selected_policy_sha256, scope.policySha256);
    for (const row of [manifest.value, result.value]) {
      assert.equal(row.experiment_id, scope.work.experimentId); assert.equal(row.configuration_hash, scope.work.configurationHash);
    }
    assert.equal(typeof result.value.verified, 'boolean');
    if (result.value.verified) { solutions++; assert.equal(result.value.discrete_log, scope.expectedDiscreteLog); }
  }
  assert.ok(solutions > 0, 'aggregate success lacks a verified partition solution');
}
