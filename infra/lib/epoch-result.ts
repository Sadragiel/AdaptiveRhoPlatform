import { contentHash } from './cloud-worker-contract.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { parseScientificBundle } from './scientific-worker.js';

export interface EpochResultExpectation {
  canonicalPlan: string; wireHash: string; rootAdmissionId: string; launchToken: string; partitionIndex: number;
  codeRevision: string; workerDllSha256: string; imageDigest: string; inputSha256: string; resultSha256: string;
}
function object(value: any) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid epoch result object');
  return value;
}
function fields(value: any, names: string[]) {
  object(value);
  if (Object.keys(value).sort().join('|') !== [...names].sort().join('|')) throw new Error('unexpected epoch result fields');
}
function digest(value: string) {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value) || /[\r\n]/.test(value)) throw new Error('invalid expected digest');
}
function file(value: any) {
  fields(value, ['base64', 'sha256']); digest(value.sha256);
  if (typeof value.base64 !== 'string' || value.base64.length > 1400000) throw new Error('epoch output file exceeds bound');
  const bytes = Buffer.from(value.base64, 'base64');
  if (!bytes.length || bytes.length > 1048576 || bytes.toString('base64') !== value.base64 || contentHash(bytes) !== value.sha256)
    throw new Error('epoch output file integrity mismatch');
  return object(JSON.parse(bytes.toString('utf8')));
}

/** Pure provenance/integrity check. Host supplies expectations from trusted artifacts
 * and durable reservation, never from the result being checked. Not lease completion. */
export function verifyEpochResult(inputBytes: Uint8Array, resultBytes: Uint8Array, expected: EpochResultExpectation) {
  const plan = parseEpochWorkPlan(expected.canonicalPlan, expected.wireHash);
  for (const hash of [expected.workerDllSha256, expected.imageDigest, expected.inputSha256, expected.resultSha256]) digest(hash);
  if (typeof expected.rootAdmissionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(expected.rootAdmissionId)
    || /[\r\n]/.test(expected.rootAdmissionId) || typeof expected.launchToken !== 'string'
    || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(expected.launchToken) || /[\r\n]/.test(expected.launchToken)
    || !Number.isSafeInteger(expected.partitionIndex) || expected.partitionIndex < 0 || expected.partitionIndex >= plan.logical_partitions
    || resultBytes.byteLength > 5 * 1024 * 1024 || contentHash(resultBytes) !== expected.resultSha256
    || inputBytes.byteLength > 12 * 1024 * 1024 || contentHash(inputBytes) !== expected.inputSha256)
    throw new Error('epoch result scope or artifact integrity mismatch');
  const parsed = parseScientificBundle(inputBytes, { experimentId: plan.experiment_id, configurationHash: plan.configuration_hash,
    taskClass: 'execution' }, expected.codeRevision);
  if (parsed.bundle.settings.distinguished_bits !== plan.distinguished_bits) throw new Error('input differs from epoch profile');
  const result = object(JSON.parse(Buffer.from(resultBytes).toString('utf8')));
  const identity = { schema_version: '14B.epoch-result.1', experiment_id: plan.experiment_id, configuration_hash: plan.configuration_hash,
    campaign_id: plan.campaign_id, epoch_id: plan.epoch_id, root_admission_id: expected.rootAdmissionId, launch_token: expected.launchToken,
    wire_plan_hash: expected.wireHash, execution_profile_hash: plan.execution_profile_hash, partition_count: plan.logical_partitions,
    partition_index: expected.partitionIndex, code_revision: expected.codeRevision, worker_dll_sha256: expected.workerDllSha256,
    image_digest: expected.imageDigest, input_sha256: expected.inputSha256, context_sha256: parsed.bundle.context.sha256,
    policy_sha256: parsed.bundle.policy.sha256 };
  fields(result, [...Object.keys(identity), 'files']);
  if (Object.entries(identity).some(([k, v]) => result[k] !== v)) throw new Error('epoch result provenance mismatch');
  fields(result.files, ['result.json', 'manifest.json', 'runtime.json']);
  const scientific = file(result.files['result.json']), manifest = file(result.files['manifest.json']);
  file(result.files['runtime.json']);
  const context = JSON.parse(parsed.contextBytes.toString('utf8'));
  for (const item of [scientific, manifest]) {
    if (item.schema_version !== '1.0.0' || item.runner_version !== 'step14a.1' || item.experiment_id !== plan.experiment_id
      || item.configuration_hash !== plan.configuration_hash || item.selected_policy_sha256 !== parsed.bundle.policy.sha256)
      throw new Error('embedded scientific provenance mismatch');
  }
  if (manifest.complete !== true || manifest.result_sha256 !== result.files['result.json'].sha256
    || manifest.logical_signature !== scientific.logical_signature || scientific.worker_count !== 1
    || typeof scientific.verified !== 'boolean'
    || ['context_id', 'curve_id', 'subgroup_id'].some(k => scientific[k] !== context[k]))
    throw new Error('embedded scientific linkage mismatch');
  digest(scientific.logical_signature);
  if (scientific.verified) {
    if (typeof scientific.discrete_log !== 'string' || scientific.discrete_log.length > 4096
      || !/^(0|[1-9][0-9]*)$/.test(scientific.discrete_log) || /[\r\n]/.test(scientific.discrete_log)
      || BigInt(scientific.discrete_log) >= BigInt(context.subgroup_order)) throw new Error('invalid solution scalar');
    if (context.validation_scalar !== undefined && scientific.discrete_log !== context.validation_scalar)
      throw new Error('known-answer mismatch');
  } else if (scientific.discrete_log !== null) throw new Error('unverified result carries solution');
  return Object.freeze({ resultSha256: expected.resultSha256, wireHash: expected.wireHash, launchToken: expected.launchToken,
    partitionIndex: expected.partitionIndex, reportedVerified: scientific.verified as boolean,
    discreteLog: scientific.discrete_log as string | null,
    knownAnswerMatched: scientific.verified && context.validation_scalar !== undefined ? true : null });
}
