import { RunTaskCommandInput, TaskDefinition } from '@aws-sdk/client-ecs';
import { ScientificDispatchV2, parseScientificDispatchV2 } from './scientific-dispatch-v2.js';
import { ScientificWorkV2 } from './scientific-work-contract-v2.js';

export interface ScientificLaunchHostV2 {
  subnet: string; securityGroup: string; capacityProvider: 'FARGATE' | 'FARGATE_SPOT';
}
function exactStringRecord(actual: unknown, expected: Readonly<Record<string,string>>) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
  const value = actual as Record<string, unknown>;
  const actualKeys = Object.keys(value).sort(), expectedKeys = Object.keys(expected).sort();
  return JSON.stringify(actualKeys) === JSON.stringify(expectedKeys)
    && expectedKeys.every(key => value[key] === expected[key]);
}
/** Pure request builder. Host network choices must come from reviewed deployment
 * configuration, never queue data. No raw callback token or settings in overrides.
 * The canonical store has already bound this dispatch to the frozen input and
 * sealed launch plan.  The final boundary accepts either the original v2
 * entrypoint or the exact reviewed pilot entrypoint, without relaxing any
 * task-definition identity or runtime property. */
export function scientificLaunchRequestV2(work: ScientificWorkV2, attempt: string, launchToken: string,
  dispatch: ScientificDispatchV2, dispatchDigest: string, host: ScientificLaunchHostV2,
  definition: TaskDefinition, requirePilotEntrypoint = false): RunTaskCommandInput {
  const d = parseScientificDispatchV2(dispatch, work), account = d.cluster.split(':')[4];
  const family = `adaptive-rho-dev-scientific-${work.task_class}`;
  const revision = Number(d.task_definition.split(':').at(-1));
  const scientificCommand = work.task_class === 'execution' ? '--scientific-execution-v2' : '--scientific-v2';
  const pilotCommand = work.task_class === 'execution' ? '--pilot-execution-v1' : '--pilot-python-v1';
  const allowedCommands = requirePilotEntrypoint ? [pilotCommand] : [scientificCommand, pilotCommand];
  const safe = (v: unknown, re: RegExp) => typeof v === 'string' && !/[\r\n]/.test(v) && re.test(v);
  if (!safe(attempt, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
    || !safe(launchToken, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    || !safe(dispatchDigest, /^sha256:[a-f0-9]{64}$/)
    || !safe(host.subnet, /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/)
    || !safe(host.securityGroup, /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/)
    || !['FARGATE', 'FARGATE_SPOT'].includes(host.capacityProvider)) throw new Error('invalid scientific launch host');
  const c = definition.containerDefinitions?.[0];
  const volume = definition.volumes?.[0], mount = c?.mountPoints?.[0];
  if (definition.volumes?.length !== 1 || volume?.name !== 'scientific-scratch'
    || Object.keys(volume).some(k => !['name', 'host'].includes(k)) || (volume.host && Object.keys(volume.host).length > 0)
    || c?.mountPoints?.length !== 1 || mount?.sourceVolume !== 'scientific-scratch'
    || mount.containerPath !== '/tmp' || mount.readOnly !== false
    || (c.volumesFrom?.length ?? 0) > 0) throw new Error('scientific scratch volume differs from reviewed runtime');
  const expectedTaskDefinitionArn = `arn:aws:ecs:us-east-1:${account}:task-definition/${family}:${revision}`;
  const expectedLogOptions = { 'awslogs-group': `/adaptive-rho/dev/scientific-v2/${work.task_class}`,
    'awslogs-region': 'us-east-1', 'awslogs-stream-prefix': 'worker', mode: 'non-blocking', 'max-buffer-size': '1m' };
  if (definition.taskDefinitionArn !== d.task_definition || d.task_definition !== expectedTaskDefinitionArn || definition.family !== family
    || definition.revision !== revision || definition.status !== 'ACTIVE'
    || definition.cpu !== '1024' || definition.memory !== '2048' || definition.networkMode !== 'awsvpc'
    || JSON.stringify(definition.requiresCompatibilities) !== JSON.stringify(['FARGATE'])
    || definition.runtimePlatform?.cpuArchitecture !== 'X86_64' || definition.runtimePlatform?.operatingSystemFamily !== 'LINUX'
    || definition.taskRoleArn !== `arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${work.task_class}-v2`
    || definition.executionRoleArn !== `arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-image-pull-v2`
    || definition.containerDefinitions?.length !== 1 || c?.name !== 'worker' || c.essential !== true
    || c.image !== `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${d.image_digest}`
    || c.readonlyRootFilesystem !== true || c.user !== '65532:65532' || c.privileged === true
    || !allowedCommands.some(command => JSON.stringify(c.command) === JSON.stringify([command]))
    || c.stopTimeout !== 30 || c.linuxParameters?.initProcessEnabled !== true
    || JSON.stringify(c.linuxParameters?.capabilities?.drop) !== JSON.stringify(['ALL'])
    || c.logConfiguration?.logDriver !== 'awslogs'
    || !exactStringRecord(c.logConfiguration.options, expectedLogOptions)
    || (c.entryPoint?.length ?? 0) > 0
    || (c.secrets?.length ?? 0) > 0 || (c.environmentFiles?.length ?? 0) > 0
    || (c.environment?.length ?? 0) > 0) throw new Error('task definition differs from reviewed scientific runtime');
  const values = {
    ADAPTIVE_RHO_SCIENTIFIC_CAMPAIGN: work.experiment_id,
    ADAPTIVE_RHO_SCIENTIFIC_ATTEMPT: attempt,
    ADAPTIVE_RHO_SCIENTIFIC_STAGE: work.task_class,
    ADAPTIVE_RHO_CONFIGURATION_HASH: work.configuration_hash,
    ADAPTIVE_RHO_DISPATCH_HASH: dispatchDigest,
    ADAPTIVE_RHO_LAUNCH_TOKEN: launchToken,
    ADAPTIVE_RHO_IMAGE_DIGEST: d.image_digest,
    ADAPTIVE_RHO_DEADLINE: String(d.deadline),
    ARTIFACT_BUCKET: `adaptive-rho-dev-artifacts-${account}-us-east-1`
  };
  return {
    cluster: d.cluster, taskDefinition: d.task_definition, count: 1,
    clientToken: launchToken, startedBy: launchToken, enableExecuteCommand: false,
    capacityProviderStrategy: [{ capacityProvider: host.capacityProvider, weight: 1 }], platformVersion: '1.4.0',
    networkConfiguration: { awsvpcConfiguration: { subnets: [host.subnet], securityGroups: [host.securityGroup], assignPublicIp: 'ENABLED' } },
    tags: Object.entries({ ScientificCampaignId: work.experiment_id, ScientificAttemptId: attempt,
      ScientificConfigurationHash: work.configuration_hash, ScientificDispatchHash: dispatchDigest }).map(([key, value]) => ({ key, value })),
    overrides: { containerOverrides: [{ name: 'worker', environment: Object.entries(values).map(([name, value]) => ({ name, value })) }] }
  };
}
