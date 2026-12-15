import { Aws, CfnParameter, CfnOutput, Duration, Fn, StackProps, aws_ecs as ecs, aws_iam as iam, aws_lambda as lambda,
  aws_lambda_nodejs as nodejs, aws_events as events, aws_events_targets as targets, aws_logs as logs,
  aws_cloudwatch as cloudwatch, aws_cloudwatch_actions as actions, aws_sns as sns, aws_sns_subscriptions as subscriptions,
  aws_sqs as sqs, aws_lambda_event_sources as sources, aws_stepfunctions as sfn,
  aws_stepfunctions_tasks as sfnTasks } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as path from 'node:path';
import { ExecutionFoundationStack } from './execution-foundation-stack.js';
import { EXECUTION_SMOKE_QUEUE } from './execution-smoke-route.js';

/** Offline reviewed extension. Deliberately not wired into the default CDK app. */
export class ExecutionPlaneStack extends ExecutionFoundationStack {
  constructor(scope: Construct, id: string, props: StackProps & { scientificWatchdogV2?: boolean }) {
    super(scope, id, props);
    const image = new CfnParameter(this, 'ApprovedImageDigest', { type: 'String', allowedPattern: '^sha256:[a-f0-9]{64}$' });
    const subnets = new CfnParameter(this, 'ReviewedPublicSubnets', { type: 'List<AWS::EC2::Subnet::Id>' });
    const email = new CfnParameter(this, 'EmergencyNotificationEmail', { type: 'String', noEcho: true });
    const table = `arn:aws:dynamodb:us-east-1:${Aws.ACCOUNT_ID}:table/adaptive-rho-dev-control-metadata`;
    const points = `arn:aws:dynamodb:us-east-1:${Aws.ACCOUNT_ID}:table/adaptive-rho-dev-distinguished-points`;
    const bucket = `adaptive-rho-dev-artifacts-${Aws.ACCOUNT_ID}-us-east-1`;
    // Custom roles need explicit writes to their own pre-created log streams.
    const grantRuntimeLogs = (fn: nodejs.NodejsFunction, suffix: string) => fn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`arn:aws:logs:us-east-1:${Aws.ACCOUNT_ID}:log-group:/adaptive-rho/dev/execution-${suffix}:log-stream:*`]
    }));
    const role = new iam.Role(this, 'WorkerRole', { roleName: 'adaptive-rho-dev-execution-worker', assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com') });
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'], resources: [`arn:aws:s3:::${bucket}/jobs/execution/*`] }));
    // DynamoDB transaction permissions are the underlying item actions, NOT
    // fictitious IAM actions named after TransactWriteItems/TransactGetItems.
    role.addToPolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'], resources: [table],
      conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['EXPERIMENT#*'] } } }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [points] }));
    const definition = new ecs.CfnTaskDefinition(this, 'WorkerTask', { family: 'adaptive-rho-dev-worker', cpu: '1024', memory: '2048',
      networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'], executionRoleArn: this.executionImageRoleArn, taskRoleArn: role.roleArn,
      runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
      volumes: [{ name: 'scratch' }], containerDefinitions: [{ name: 'worker', essential: true,
        image: `${this.executionRepositoryUri}@${image.valueAsString}`, command: ['--partition'], user: '65532:65532', readonlyRootFilesystem: true,
        stopTimeout: 60, linuxParameters: { initProcessEnabled: true, capabilities: { drop: ['ALL'] } },
        mountPoints: [{ sourceVolume: 'scratch', containerPath: '/tmp', readOnly: false }],
        environment: [{ name: 'ARTIFACT_BUCKET', value: bucket },
          { name: 'EXECUTION_QUEUE_URL', value: `https://sqs.us-east-1.amazonaws.com/${Aws.ACCOUNT_ID}/adaptive-rho-dev-execution` }],
        logConfiguration: { logDriver: 'awslogs', options: { 'awslogs-group': this.executionLogGroupName, 'awslogs-region': 'us-east-1', 'awslogs-stream-prefix': 'worker' } }
      }] });
    const watchdog = new nodejs.NodejsFunction(this, 'Watchdog', { functionName: 'adaptive-rho-dev-execution-watchdog',
      role: new iam.Role(this, 'WatchdogRole', { roleName: 'adaptive-rho-dev-execution-watchdog', assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') }),
      entry: path.join(__dirname, props.scientificWatchdogV2
        ? '../lambda/scientific-execution-watchdog-handler.ts' : '../lambda/execution-watchdog-handler.ts'), runtime: lambda.Runtime.NODEJS_22_X,
      bundling: { externalModules: [] },
      timeout: Duration.seconds(50), memorySize: 256, reservedConcurrentExecutions: 1,
      logGroup: new logs.LogGroup(this, 'WatchdogLogs', { logGroupName: '/adaptive-rho/dev/execution-watchdog', retention: logs.RetentionDays.TWO_WEEKS }),
      environment: { EXECUTION_CLUSTER_ARN: this.executionClusterArn } });
    grantRuntimeLogs(watchdog, 'watchdog');
    watchdog.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:Scan', 'dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'], resources: [table] }));
    if (props.scientificWatchdogV2) watchdog.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ScientificCampaignWatchdogWrites', actions: ['dynamodb:PutItem'], resources: [table],
      conditions: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' }, Null: { 'dynamodb:LeadingKeys': 'false' },
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['SCIENTIFIC_CAMPAIGN#v2-*'] } }
    }));
    watchdog.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:ListTasks'], resources: ['*'], conditions: { ArnEquals: { 'ecs:cluster': this.executionClusterArn } } }));
    const tasksArn = `arn:aws:ecs:us-east-1:${Aws.ACCOUNT_ID}:task/adaptive-rho-dev-execution/*`;
    watchdog.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:DescribeTasks', 'ecs:StopTask'], resources: [tasksArn] }));
    new events.Rule(this, 'WatchdogSchedule', { ruleName: 'adaptive-rho-dev-execution-watchdog-tick', schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(watchdog, { retryAttempts: 0 })] });
    const alarmTopic = new sns.Topic(this, 'EmergencyTopic', { topicName: 'adaptive-rho-dev-execution-emergency' });
    alarmTopic.addSubscription(new subscriptions.EmailSubscription(email.valueAsString));
    const alarm = new cloudwatch.Alarm(this, 'WatchdogFailureAlarm', { alarmName: 'adaptive-rho-dev-execution-watchdog-errors', metric: watchdog.metricErrors({ period: Duration.minutes(1) }),
      threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING });
    alarm.addAlarmAction(new actions.SnsAction(alarmTopic));
    const launcher = new nodejs.NodejsFunction(this, 'Launcher', { functionName: 'adaptive-rho-dev-execution-launcher',
      role: new iam.Role(this, 'LauncherRole', { roleName: 'adaptive-rho-dev-execution-launcher', assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') }),
      entry: path.join(__dirname, '../lambda/execution-launch-handler.ts'), runtime: lambda.Runtime.NODEJS_22_X,
      bundling: { externalModules: [] },
      timeout: Duration.seconds(50), memorySize: 256, reservedConcurrentExecutions: 1,
      logGroup: new logs.LogGroup(this, 'LauncherLogs', { logGroupName: '/adaptive-rho/dev/execution-launcher', retention: logs.RetentionDays.TWO_WEEKS }),
      environment: { WORKER_TASK_DEFINITION_ARN: definition.ref, WORKER_SECURITY_GROUP_ID: this.executionSecurityGroupId,
        WORKER_SUBNET_IDS: Fn.join(',', subnets.valueAsList) } });
    grantRuntimeLogs(launcher, 'launcher');
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'], resources: [table] }));
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:RunTask'], resources: [definition.ref] }));
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:DescribeTaskDefinition'], resources: ['*'],
      conditions: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } }));
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:DescribeTasks'], resources: [tasksArn] }));
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:TagResource'], resources: [tasksArn],
      conditions: { StringEquals: { 'ecs:CreateAction': 'RunTask' } } }));
    launcher.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [role.roleArn, this.executionImageRoleArn],
      conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } } }));
    const controllers: nodejs.NodejsFunction[] = [];
    for (const kind of ['Coordinator', 'Reconciler'] as const) {
      const suffix = kind.toLowerCase();
      const controller = new nodejs.NodejsFunction(this, kind, {
        functionName: `adaptive-rho-dev-execution-${suffix}`,
        role: new iam.Role(this, `${kind}Role`, { roleName: `adaptive-rho-dev-execution-${suffix}`, assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') }),
        entry: path.join(__dirname, `../lambda/execution-${suffix}-handler.ts`),
        runtime: lambda.Runtime.NODEJS_22_X, bundling: { externalModules: [] },
        timeout: Duration.seconds(50), memorySize: 256, reservedConcurrentExecutions: 1,
        logGroup: new logs.LogGroup(this, `${kind}Logs`, {
          logGroupName: `/adaptive-rho/dev/execution-${suffix}`, retention: logs.RetentionDays.TWO_WEEKS }),
        environment: { WORKER_TASK_DEFINITION_ARN: definition.ref, WORKER_SECURITY_GROUP_ID: this.executionSecurityGroupId,
          WORKER_SUBNET_IDS: Fn.join(',', subnets.valueAsList), ARTIFACT_BUCKET: bucket }
      });
      grantRuntimeLogs(controller, suffix);
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'], resources: [table] }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'], resources: [`arn:aws:s3:::${bucket}/jobs/execution/*`] }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:SendTaskHeartbeat', 'states:SendTaskSuccess', 'states:SendTaskFailure'], resources: ['*'],
        conditions: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:GetExecutionHistory', 'states:DescribeExecution'],
        resources: [`arn:aws:states:us-east-1:${Aws.ACCOUNT_ID}:execution:adaptive-rho-dev-*:*`] }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:RunTask'], resources: [definition.ref] }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:DescribeTasks'], resources: [tasksArn] }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:DescribeTaskDefinition'], resources: ['*'],
        conditions: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['ecs:TagResource'], resources: [tasksArn],
        conditions: { StringEquals: { 'ecs:CreateAction': 'RunTask' } } }));
      controller.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [role.roleArn, this.executionImageRoleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } } }));
      const failure = new cloudwatch.Alarm(this, `${kind}FailureAlarm`, {
        alarmName: `adaptive-rho-dev-execution-${suffix}-errors`,
        metric: controller.metricErrors({ period: Duration.minutes(1) }), threshold: 1, evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING });
      failure.addAlarmAction(new actions.SnsAction(alarmTopic));
      controllers.push(controller);
    }
    // Do not consume Step 13's existing research queue during bounded acceptance.
    const dlq = new sqs.Queue(this, 'ExecutionSmokeDlq', { queueName: 'adaptive-rho-dev-execution-smoke-dlq',
      encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, retentionPeriod: Duration.days(14) });
    const queue = new sqs.Queue(this, 'ExecutionSmokeQueue', { queueName: EXECUTION_SMOKE_QUEUE,
      encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, visibilityTimeout: Duration.minutes(5),
      retentionPeriod: Duration.days(4), deadLetterQueue: { queue: dlq, maxReceiveCount: 3 } });
    controllers[0].addEventSource(new sources.SqsEventSource(queue, { batchSize: 1, reportBatchItemFailures: true }));
    const dlqAlarm = new cloudwatch.Alarm(this, 'ExecutionSmokeDlqAlarm', {
      alarmName: 'adaptive-rho-dev-execution-smoke-dlq',
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1) }),
      threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING });
    dlqAlarm.addAlarmAction(new actions.SnsAction(alarmTopic));
    const dispatch = new sfnTasks.SqsSendMessage(this, 'DispatchBoundedExecution', {
      queue, integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      messageBody: sfn.TaskInput.fromObject({ schema_version: '1.0.0', task_class: 'execution', task_token: sfn.JsonPath.taskToken,
        experiment_id: sfn.JsonPath.stringAt('$.experiment_id'), input: sfn.JsonPath.objectAt('$') }),
      heartbeatTimeout: sfn.Timeout.duration(Duration.minutes(2)), taskTimeout: sfn.Timeout.duration(Duration.minutes(25)) });
    const smoke = new sfn.StateMachine(this, 'ExecutionSmokeWorkflow', {
      stateMachineName: 'adaptive-rho-dev-execution-smoke', stateMachineType: sfn.StateMachineType.STANDARD,
      role: new iam.Role(this, 'ExecutionSmokeWorkflowRole', { roleName: 'adaptive-rho-dev-execution-smoke-workflow', assumedBy: new iam.ServicePrincipal('states.amazonaws.com') }),
      timeout: Duration.minutes(30), definitionBody: sfn.DefinitionBody.fromChainable(dispatch),
      logs: { destination: new logs.LogGroup(this, 'ExecutionSmokeWorkflowLogs', {
        logGroupName: '/adaptive-rho/dev/execution-smoke-workflow', retention: logs.RetentionDays.TWO_WEEKS }),
      includeExecutionData: false, level: sfn.LogLevel.ERROR } });
    new CfnOutput(this, 'ExecutionSmokeWorkflowArn', { value: smoke.stateMachineArn });
    controllers[1].addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:Scan'], resources: [table] }));
    new events.Rule(this, 'ReconcilerSchedule', { ruleName: 'adaptive-rho-dev-execution-reconciler-tick', schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(controllers[1], { retryAttempts: 0 })] });
    new CfnOutput(this, 'WorkerTaskDefinitionArn', { value: definition.ref });
    new CfnOutput(this, 'LauncherArn', { value: launcher.functionArn });
    new CfnOutput(this, 'WatchdogArn', { value: watchdog.functionArn });
  }
}
