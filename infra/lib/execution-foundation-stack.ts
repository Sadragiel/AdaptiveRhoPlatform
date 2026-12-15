import { CfnOutput, CfnParameter, RemovalPolicy, Stack, StackProps, Tags,
  aws_ec2 as ec2, aws_ecr as ecr, aws_ecs as ecs, aws_iam as iam, aws_logs as logs } from 'aws-cdk-lib';
import { Construct } from 'constructs';

/** Offline-only foundation. Not registered in bin/app.ts; NOT ready for deploy.
 * Task definitions/launcher/durable watchdog follow after the cloud worker contract.
 * Existing control-plane task roles remain separate from this image-pull role.
 */
export class ExecutionFoundationStack extends Stack {
  public readonly executionClusterArn: string;
  public readonly executionSecurityGroupId: string;
  public readonly executionRepositoryUri: string;
  public readonly executionImageRoleArn: string;
  public readonly executionLogGroupName: string;
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    if (props.env?.region !== 'us-east-1') throw new Error('execution region must be us-east-1');
    const prefix = 'adaptive-rho-dev';
    for (const [key, value] of Object.entries({ Project: 'AdaptiveRhoPlatform', Environment: 'dev',
      ManagedBy: 'AWS-CDK', CostCenter: 'DissertationResearch', BudgetScope: 'AdaptiveRhoPlatform-dev' })) Tags.of(this).add(key, value);
    const vpc = new CfnParameter(this, 'ExistingVpcId', { type: 'AWS::EC2::VPC::Id',
      description: 'Existing reviewed VPC; no lookup or new VPC is performed.' });
    const group = new ec2.CfnSecurityGroup(this, 'WorkerSecurityGroup', {
      groupDescription: 'Adaptive Rho ephemeral workers: no unsolicited ingress, HTTPS egress',
      vpcId: vpc.valueAsString, securityGroupIngress: [],
      securityGroupEgress: [{ ipProtocol: 'tcp', fromPort: 443, toPort: 443, cidrIp: '0.0.0.0/0', description: 'AWS HTTPS APIs and image pull' }]
    });
    const repository = new ecr.CfnRepository(this, 'WorkerRepository', {
      repositoryName: `${prefix}-workers`, imageTagMutability: 'IMMUTABLE',
      encryptionConfiguration: { encryptionType: 'AES256' },
      imageScanningConfiguration: { scanOnPush: true }
    });
    // Keep scientific image versions until an explicit retention review.
    repository.applyRemovalPolicy(RemovalPolicy.RETAIN);
    const logGroup = new logs.CfnLogGroup(this, 'WorkerLogs', {
      logGroupName: '/adaptive-rho/dev/workers', retentionInDays: 14
    });
    logGroup.applyRemovalPolicy(RemovalPolicy.RETAIN);
    const executionRole = new iam.CfnRole(this, 'TaskExecutionRole', {
      roleName: `${prefix}-worker-image-execution`,
      assumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow',
        Principal: { Service: 'ecs-tasks.amazonaws.com' }, Action: 'sts:AssumeRole' }] },
      policies: [{ policyName: 'PullOnlyDevImagesAndWriteWorkerLogs', policyDocument: {
        Version: '2012-10-17', Statement: [
          { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*',
            Condition: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } },
          { Effect: 'Allow', Action: ['ecr:BatchCheckLayerAvailability', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'], Resource: repository.attrArn },
          { Effect: 'Allow', Action: ['logs:CreateLogStream', 'logs:PutLogEvents'], Resource: logGroup.attrArn }
        ] } }]
    });
    const cluster = new ecs.CfnCluster(this, 'ExecutionCluster', {
      clusterName: `${prefix}-execution`, capacityProviders: ['FARGATE', 'FARGATE_SPOT'],
      clusterSettings: [{ name: 'containerInsights', value: 'disabled' }],
      defaultCapacityProviderStrategy: [{ capacityProvider: 'FARGATE', weight: 1 }]
    });
    this.executionClusterArn = cluster.attrArn;
    this.executionSecurityGroupId = group.attrGroupId;
    this.executionRepositoryUri = repository.attrRepositoryUri;
    this.executionImageRoleArn = executionRole.attrArn;
    this.executionLogGroupName = logGroup.ref;
    new CfnOutput(this, 'ClusterArn', { value: cluster.attrArn });
    new CfnOutput(this, 'WorkerSecurityGroupId', { value: group.attrGroupId });
    new CfnOutput(this, 'WorkerRepositoryUri', { value: repository.attrRepositoryUri });
    new CfnOutput(this, 'TaskExecutionRoleArn', { value: executionRole.attrArn });
  }
}
