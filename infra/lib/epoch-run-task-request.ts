import { RunTaskCommandInput } from '@aws-sdk/client-ecs';
import { epochDispatchIntent } from './epoch-dispatch-intent.js';
import { EpochExecutionExpectation } from './epoch-result-store.js';
import { Admission, LaunchConfig } from './durable-execution.js';
import { ArtifactReference, } from './cloud-worker-transports.js';
import { contentHash } from './cloud-worker-contract.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Pure request assembly only. No sender; descriptor must equal freshly derived
 * bytes. Future sender must recheck transactional gates and task definition. */
export function epochRunTaskRequest(canonical: string, e: EpochExecutionExpectation, input: ArtifactReference,
  admission: Admission, slot: { token: string; status: string; reserved_at: number; envelope_hash: string },
  config: LaunchConfig, now: number): RunTaskCommandInput {
  if (canonical !== epochDispatchIntent(e, input, admission, slot, config, now))
    throw new Error('pinned dispatch differs from current launch inputs');
  const d = JSON.parse(canonical), p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
  if (!/^sha256:[a-f0-9]{64}$/.test(admission.work.configurationHash) || /[\r\n]/.test(admission.work.configurationHash))
    throw new Error('invalid root configuration hash');
  const tags = { ExperimentId: e.rootAdmissionId, ConfigurationHash: admission.work.configurationHash,
    LaunchToken: e.launchToken, EnvelopeHash: slot.envelope_hash, EpochId: p.epoch_id,
    EpochExperimentId: p.experiment_id, EpochConfigurationHash: p.configuration_hash,
    WirePlanHash: e.wireHash, DispatchHash: contentHash(Buffer.from(canonical)) };
  return {
    cluster: d.cluster, taskDefinition: d.task_definition, clientToken: e.launchToken,
    count: 1, launchType: 'FARGATE', platformVersion: '1.4.0', startedBy: e.launchToken,
    enableExecuteCommand: false,
    networkConfiguration: { awsvpcConfiguration: { subnets: [...d.subnets],
      securityGroups: [d.security_group], assignPublicIp: 'ENABLED' } },
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
    overrides: { cpu: '1024', memory: '2048', containerOverrides: [{ name: 'worker',
      // Versioned command is intentionally not wired into the existing CLI/image.
      command: ['--epoch-v1'],
      environment: [
        { name: 'ADAPTIVE_RHO_ROOT_ADMISSION_ID', value: e.rootAdmissionId },
        { name: 'ADAPTIVE_RHO_LAUNCH_TOKEN', value: e.launchToken },
        { name: 'ADAPTIVE_RHO_DISPATCH_HASH', value: tags.DispatchHash },
        { name: 'ADAPTIVE_RHO_IMAGE_DIGEST', value: e.imageDigest },
        { name: 'ADAPTIVE_RHO_DEADLINE', value: String(d.deadline) }
      ] }] }
  };
}
