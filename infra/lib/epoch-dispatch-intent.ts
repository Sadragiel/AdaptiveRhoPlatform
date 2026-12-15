import { LaunchConfig, Admission } from './durable-execution.js';
import { EpochExecutionExpectation } from './epoch-result-store.js';
import { ArtifactReference } from './cloud-worker-transports.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { estimateEnvelope } from './execution-envelope.js';
import { workKey } from './cloud-worker-contract.js';

/** Pure reviewed launch descriptor. Not RunTask and not authority to dispatch. */
export function epochDispatchIntent(e: EpochExecutionExpectation, input: ArtifactReference,
  admission: Admission, slot: { token: string; status: string; reserved_at: number; envelope_hash: string },
  config: LaunchConfig, now: number) {
  const p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash), estimate = estimateEnvelope(admission.envelope, admission.rates, now);
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(admission.clusterArn)
    || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task-definition\/adaptive-rho-dev-[a-z-]+:[0-9]+$/.test(config.taskDefinitionArn)
    || /[\r\n]/.test(admission.clusterArn + config.taskDefinitionArn)
    || admission.clusterArn.split(':')[4] !== config.taskDefinitionArn.split(':')[4]
    || config.subnetIds.length < 1 || config.subnetIds.length > 2 || new Set(config.subnetIds).size !== config.subnetIds.length
    || config.subnetIds.some(s => !/^subnet-[a-f0-9]+$/.test(s) || /[\r\n]/.test(s))
    || !/^sg-[a-f0-9]+$/.test(config.securityGroupId) || /[\r\n]/.test(config.securityGroupId)
    || admission.work.experimentId !== e.rootAdmissionId || admission.work.taskClass !== 'execution'
    || admission.envelope.imageDigest !== e.imageDigest || admission.deadline !== p.deadline_unix_seconds
    || admission.month !== new Date(now * 1000).toISOString().slice(0, 7)
    || slot.envelope_hash !== estimate.envelopeHash || slot.token !== e.launchToken || slot.status !== 'RESERVED'
    || !Number.isSafeInteger(slot.reserved_at) || now < slot.reserved_at || now - slot.reserved_at > 60
    || now >= slot.reserved_at + admission.envelope.taskDeadlineSeconds
    || now + 60 + admission.envelope.stopGraceSeconds >= admission.deadline
    || p.maximum_total_starts > admission.envelope.maxTaskStarts || p.maximum_concurrent_workers > admission.envelope.maxConcurrentTasks
    || !Number.isSafeInteger(e.partitionIndex) || e.partitionIndex < 0 || e.partitionIndex >= p.logical_partitions)
    throw new Error('invalid dispatch scope or bounds');
  if (input.sha256 !== e.inputSha256 || input.key !== `${workKey({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' })}/objects/${e.inputSha256.slice(7)}`
    || typeof input.versionId !== 'string' || !input.versionId || input.versionId === 'null' || input.versionId.length > 1024
    || /[\r\n]/.test(input.versionId) || !Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > 12 * 1024 * 1024)
    throw new Error('invalid dispatch input');
  return JSON.stringify({ schema_version: '14B.dispatch-intent.1', root_admission_id: e.rootAdmissionId,
    launch_token: e.launchToken, wire_plan_hash: e.wireHash,
    input: { key: input.key, versionId: input.versionId, sha256: input.sha256, bytes: input.bytes },
    cluster: admission.clusterArn, task_definition: config.taskDefinitionArn,
    subnets: [...config.subnetIds].sort(), security_group: config.securityGroupId,
    image_digest: e.imageDigest, code_revision: e.codeRevision, worker_dll_sha256: e.workerDllSha256,
    partition: e.partitionIndex, deadline: Math.min(admission.deadline, slot.reserved_at + admission.envelope.taskDeadlineSeconds),
    count: 1, vcpu: 1, memory_gib: 2 });
}
