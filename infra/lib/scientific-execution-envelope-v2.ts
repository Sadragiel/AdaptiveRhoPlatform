import { contentHash } from './cloud-worker-contract.js';
import { scientificWorkKeyV2 } from './scientific-work-contract-v2.js';
import type { scientificCloudExecutionPartitionV2 } from './scientific-execution-partition-v2.js';

export type ExecutionOutputV2 = Awaited<ReturnType<ReturnType<typeof scientificCloudExecutionPartitionV2>>>;
export interface ExecutionIdentityV2 { campaign: string; configurationHash: string; attempt: string; taskArn: string }
const lineageKeys = ['schema_version', 'stage', 'experiment_id', 'configuration_hash', 'walk_configuration_hash',
  'settings_sha256', 'held_out_sha256', 'context_sha256', 'policy_sha256', 'result_sha256', 'partition_index', 'partition_count'];
function exact(value: any, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length
    || keys.some(k => !Object.hasOwn(value, k))) throw new Error('invalid execution envelope fields');
}
/** Structural/provenance check only. Coordinator must independently validate
 * mathematics, selected policy, dispatch settings and cross-partition membership. */
export function decodeExecutionEnvelopeV2(input: Uint8Array, identity: ExecutionIdentityV2): ExecutionOutputV2 {
  scientificWorkKeyV2(identity.campaign, identity.configurationHash, 'execution');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(identity.attempt)
    || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/.test(identity.taskArn)
    || input.length < 1 || input.length > 100000000) throw new Error('invalid execution envelope identity/size');
  const v = JSON.parse(Buffer.from(input).toString('utf8'));
  exact(v, ['schema_version', 'attempt', 'taskArn', 'result_base64', 'lineage']); exact(v.lineage, lineageKeys);
  const l = v.lineage;
  if (v.schema_version !== '2.0.0' || v.attempt !== identity.attempt || v.taskArn !== identity.taskArn
    || typeof v.result_base64 !== 'string' || !v.result_base64.length || v.result_base64.length > 99000000
    || l.schema_version !== '2.0.0' || l.stage !== 'execution' || l.experiment_id !== identity.campaign
    || l.configuration_hash !== identity.configurationHash || ![0, 1].includes(l.partition_index) || l.partition_count !== 2
    || ['configuration_hash', 'walk_configuration_hash', 'settings_sha256', 'held_out_sha256', 'context_sha256',
      'policy_sha256', 'result_sha256'].some(k => typeof l[k] !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(l[k])))
    throw new Error('execution envelope binding mismatch');
  const result = Buffer.from(v.result_base64, 'base64');
  if (result.toString('base64') !== v.result_base64 || contentHash(result) !== l.result_sha256)
    throw new Error('execution result encoding/hash mismatch');
  return Object.freeze({ result, lineage: Object.freeze({ ...l }) });
}
export function encodeExecutionEnvelopeV2(output: ExecutionOutputV2, identity: ExecutionIdentityV2): Buffer {
  const bytes = Buffer.from(JSON.stringify({ schema_version: '2.0.0', attempt: identity.attempt,
    taskArn: identity.taskArn, result_base64: Buffer.from(output.result).toString('base64'), lineage: output.lineage }));
  decodeExecutionEnvelopeV2(bytes, identity); return bytes;
}
