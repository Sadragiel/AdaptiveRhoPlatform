import { scientificStagesV2 } from './scientific-work-contract-v2.js';
import { scientificWorkerIamV2 } from './scientific-worker-iam-v2.js';
import { ScientificDpBoundaryV2, scientificDpIamV2, validateScientificDpBoundaryV2 } from './scientific-dp-scope-v2.js';

/** Published, verified platform manifests, not OCI multi-platform index hashes. */
export const scientificRuntimeImagesV2 = Object.freeze({
  python: 'sha256:02cbdddd2c3a0bc466cb8e6a6d364d2475e4ad8969b8a5d50b2352078c36ddfa',
  execution: 'sha256:e881efa7af9bfdb9eb50b11508c999f6c547d7aa68ff0136839bae5aca8e67a1',
});
/** Offline add-only CloudFormation fragment. No stack binding, network,
 * services, tasks, workflow starts or deploy action. Requires exact campaign
 * identity and separate IAM/deployment authority before integration. */
export function scientificRuntimeResourcesV2(account: string, boundary: ScientificDpBoundaryV2) {
  const b = { ...boundary }; validateScientificDpBoundaryV2(b);
  if (!/^[0-9]{12}$/.test(account) || /[\r\n]/.test(account)
    || b.codeRevision !== '6d7b466af25e52d419254740b9fa75e9983b02d9'
    || b.assemblyHash !== '1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a')
    throw new Error('runtime scope differs from verified published artifacts');
  const resources: Record<string, { Type: string; Properties: any }> = {};
  const region = { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } };
  const repo = `arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`;
  const logName = (stage: string) => `/adaptive-rho/dev/scientific-v2/${stage}`;
  const trust = scientificWorkerIamV2(account, b.campaign, b.configurationHash, 'generation').AssumeRolePolicyDocument;
  resources.ScientificV2ImagePullRole = { Type: 'AWS::IAM::Role', Properties: {
    RoleName: 'adaptive-rho-dev-scientific-image-pull-v2', AssumeRolePolicyDocument: trust,
    Policies: [{ PolicyName: 'ScientificImagesAndLogsOnly', PolicyDocument: { Version: '2012-10-17', Statement: [
      { Sid: 'AuthenticateEcr', Effect: 'Allow', Action: ['ecr:GetAuthorizationToken'], Resource: '*', Condition: region },
      { Sid: 'ReadExistingWorkerRepository', Effect: 'Allow', Action: ['ecr:BatchCheckLayerAvailability', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'], Resource: repo, Condition: region },
      { Sid: 'WriteScientificLogs', Effect: 'Allow', Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        Resource: scientificStagesV2.map(s => `arn:aws:logs:us-east-1:${account}:log-group:${logName(s)}:log-stream:worker/*`), Condition: region },
    ] } }] } };
  for (const stage of scientificStagesV2) {
    const id = 'ScientificV2' + stage[0].toUpperCase() + stage.slice(1);
    const role = scientificWorkerIamV2(account, b.campaign, b.configurationHash, stage);
    const statements: unknown[] = [...role.PolicyDocument.Statement];
    if (stage === 'execution') statements.push(scientificDpIamV2(account, b));
    resources[id + 'Role'] = { Type: 'AWS::IAM::Role', Properties: {
      RoleName: role.RoleName, AssumeRolePolicyDocument: role.AssumeRolePolicyDocument,
      Policies: [{ PolicyName: 'ScientificCampaignStageOnly', PolicyDocument: { Version: '2012-10-17', Statement: statements } }] } };
    resources[id + 'Log'] = { Type: 'AWS::Logs::LogGroup', Properties: { LogGroupName: logName(stage), RetentionInDays: 7 } };
    resources[id + 'Task'] = { Type: 'AWS::ECS::TaskDefinition', Properties: {
      Family: `adaptive-rho-dev-scientific-${stage}`, Cpu: '1024', Memory: '2048', NetworkMode: 'awsvpc',
      RequiresCompatibilities: ['FARGATE'], RuntimePlatform: { CpuArchitecture: 'X86_64', OperatingSystemFamily: 'LINUX' },
      ExecutionRoleArn: { 'Fn::GetAtt': ['ScientificV2ImagePullRole', 'Arn'] },
      TaskRoleArn: { 'Fn::GetAtt': [id + 'Role', 'Arn'] }, Volumes: [{ Name: 'scientific-scratch' }],
      ContainerDefinitions: [{ Name: 'worker', Essential: true, User: '65532:65532', ReadonlyRootFilesystem: true,
        Image: `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${stage === 'execution' ? scientificRuntimeImagesV2.execution : scientificRuntimeImagesV2.python}`,
        Command: [stage === 'execution' ? '--scientific-execution-v2' : '--scientific-v2'],
        MountPoints: [{ SourceVolume: 'scientific-scratch', ContainerPath: '/tmp', ReadOnly: false }],
        LinuxParameters: { Capabilities: { Drop: ['ALL'] }, InitProcessEnabled: true }, StopTimeout: 30,
        LogConfiguration: { LogDriver: 'awslogs', Options: { 'awslogs-group': { Ref: id + 'Log' },
          'awslogs-region': 'us-east-1', 'awslogs-stream-prefix': 'worker', mode: 'non-blocking', 'max-buffer-size': '1m' } },
      }] } };
  }
  return resources;
}
