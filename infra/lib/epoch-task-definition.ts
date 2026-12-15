import { TaskDefinition } from '@aws-sdk/client-ecs';
import { contentHash } from './cloud-worker-contract.js';

/** Verify an exact reviewed response snapshot as well as critical runtime bounds.
 * approvedHash must come from deployment review, never from the response itself. */
export function verifyEpochTaskDefinition(definition: TaskDefinition, approvedHash: string,
  expected: { task_definition: string; image_digest: string }) {
  const hash = contentHash(Buffer.from(JSON.stringify(definition)));
  const c = definition.containerDefinitions?.[0], account = expected.task_definition.split(':')[4];
  if (!/^sha256:[a-f0-9]{64}$/.test(approvedHash) || /[\r\n]/.test(approvedHash) || hash !== approvedHash
    || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task-definition\/adaptive-rho-dev-[a-z-]+:[1-9][0-9]*$/.test(expected.task_definition)
    || /[\r\n]/.test(expected.task_definition) || !/^sha256:[a-f0-9]{64}$/.test(expected.image_digest) || /[\r\n]/.test(expected.image_digest)
    || definition.taskDefinitionArn !== expected.task_definition || definition.status !== 'ACTIVE'
    || definition.cpu !== '1024' || definition.memory !== '2048' || definition.networkMode !== 'awsvpc'
    || !definition.requiresCompatibilities?.includes('FARGATE')
    || definition.runtimePlatform?.cpuArchitecture !== 'X86_64' || definition.runtimePlatform?.operatingSystemFamily !== 'LINUX'
    || definition.containerDefinitions?.length !== 1 || c?.name !== 'worker' || c.essential !== true
    || !c.image?.endsWith('@' + expected.image_digest) || c.readonlyRootFilesystem !== true || c.user !== '65532:65532'
    || c.privileged === true || c.restartPolicy?.enabled === true
    || JSON.stringify(c.entryPoint) !== JSON.stringify(['node', '/app/worker.cjs'])
    || JSON.stringify(c.command) !== JSON.stringify(['--epoch-v1'])
    || !definition.taskRoleArn?.startsWith('arn:aws:iam::' + account + ':role/adaptive-rho-dev-')
    || !definition.executionRoleArn?.startsWith('arn:aws:iam::' + account + ':role/adaptive-rho-dev-'))
    throw new Error('unreviewed epoch task definition');
  return hash;
}
