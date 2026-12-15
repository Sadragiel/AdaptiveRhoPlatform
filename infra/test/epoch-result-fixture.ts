import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { serializeEpochWorkPlan, epochWorkPlanHash, executionProfileHash } from '../lib/epoch-work-plan.js';
export const encode = (v: any) => Buffer.from(JSON.stringify(v));
export const packed = (v: any) => { const bytes = encode(v); return { base64: bytes.toString('base64'), sha256: contentHash(bytes) }; };
export function fixture() {
  const context = JSON.parse(readFileSync(resolve('../artifacts/generated/step06-smoke/contexts/000000.json'), 'utf8'));
  const policy = JSON.parse(readFileSync(resolve('../artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'), 'utf8'));
  const plan = JSON.parse(readFileSync(resolve('../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8'));
  plan.configuration_hash = policy.configuration_hash; plan.execution_profile_hash = executionProfileHash(plan);
  const revision = 'a'.repeat(40), token = '11111111-1111-4111-8111-111111111111';
  const input = { schema_version: '14A.1', experiment_id: plan.experiment_id, configuration_hash: plan.configuration_hash,
    code_revision: revision, context: packed(context), policy: packed(policy), settings: { walk_count: 64, distinguished_bits: plan.distinguished_bits, max_segment_steps: 256 } };
  const scientific = { schema_version: '1.0.0', runner_version: 'step14a.1', experiment_id: plan.experiment_id,
    configuration_hash: plan.configuration_hash, selected_policy_sha256: input.policy.sha256,
    context_id: context.context_id, curve_id: context.curve_id, subgroup_id: context.subgroup_id,
    worker_count: 1, logical_signature: `sha256:${'c'.repeat(64)}`, verified: true, discrete_log: '203' };
  const manifest = { schema_version: '1.0.0', runner_version: 'step14a.1', experiment_id: plan.experiment_id,
    configuration_hash: plan.configuration_hash, selected_policy_sha256: input.policy.sha256, complete: true,
    result_sha256: packed(scientific).sha256, logical_signature: scientific.logical_signature };
  const result = { schema_version: '14B.epoch-result.1', experiment_id: plan.experiment_id, configuration_hash: plan.configuration_hash,
    campaign_id: plan.campaign_id, epoch_id: plan.epoch_id, root_admission_id: 'root', launch_token: token,
    wire_plan_hash: epochWorkPlanHash(plan), execution_profile_hash: plan.execution_profile_hash, partition_count: 2, partition_index: 0,
    code_revision: revision, worker_dll_sha256: `sha256:${'d'.repeat(64)}`, image_digest: `sha256:${'e'.repeat(64)}`,
    input_sha256: contentHash(encode(input)), context_sha256: input.context.sha256, policy_sha256: input.policy.sha256,
    files: { 'result.json': packed(scientific), 'manifest.json': packed(manifest), 'runtime.json': packed({ elapsed: 1 }) } };
  const expected = { canonicalPlan: serializeEpochWorkPlan(plan), wireHash: epochWorkPlanHash(plan), rootAdmissionId: 'root', launchToken: token,
    partitionIndex: 0, codeRevision: revision, workerDllSha256: result.worker_dll_sha256, imageDigest: result.image_digest,
    inputSha256: result.input_sha256, resultSha256: contentHash(encode(result)) };
  return { input, result, expected, scientific, manifest };
}
