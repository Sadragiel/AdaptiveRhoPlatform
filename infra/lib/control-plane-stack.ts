import * as path from 'node:path';
import {
  Aws, CfnOutput, CfnParameter, Duration, Fn, RemovalPolicy, Stack, StackProps, Tags,
  aws_apigateway as apigw,
  aws_apigatewayv2 as apigwv2,
  aws_budgets as budgets,
  aws_cloudwatch as cloudwatch,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as lambdaNode,
  aws_logs as logs,
  aws_s3 as s3,
  aws_sqs as sqs,
  aws_stepfunctions as sfn,
  aws_stepfunctions_tasks as tasks
} from 'aws-cdk-lib';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { HttpIamAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { Construct } from 'constructs';
import { ScientificWorkflowV2 } from './scientific-workflow-v2.js';

export interface AdaptiveRhoControlPlaneProps extends StackProps {
  environmentName: 'dev' | 'staging';
  scientificV2?: boolean;
}

interface QueuePair { queue: sqs.Queue; deadLetterQueue: sqs.Queue }

export class AdaptiveRhoControlPlaneStack extends Stack {
  public readonly runtimeOutputs: Record<string, string> = {};

  constructor(scope: Construct, id: string, props: AdaptiveRhoControlPlaneProps) {
    super(scope, id, props);
    const environment = props.environmentName;
    if (props.scientificV2 && environment !== 'dev') throw new Error('scientific-v2 is dev-only');
    const prefix = `adaptive-rho-${environment}`;
    const transientRemoval = environment === 'dev' ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN;
    Tags.of(this).add('Project', 'AdaptiveRhoPlatform');
    Tags.of(this).add('Environment', environment);
    Tags.of(this).add('ManagedBy', 'AWS-CDK');
    Tags.of(this).add('CostCenter', 'DissertationResearch');
    Tags.of(this).add('BudgetScope', `AdaptiveRhoPlatform-${environment}`);

    const artifacts = new s3.Bucket(this, 'ArtifactBucket', {
      bucketName: `${prefix}-artifacts-${Aws.ACCOUNT_ID}-${Aws.REGION}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
      lifecycleRules: [
        { id: 'temporary-30-days', prefix: 'temporary/', expiration: Duration.days(30),
          noncurrentVersionExpiration: Duration.days(30), abortIncompleteMultipartUploadAfter: Duration.days(1) },
        { id: 'noncurrent-versions-30-days', noncurrentVersionExpiration: Duration.days(30),
          abortIncompleteMultipartUploadAfter: Duration.days(1) }
      ]
    });

    const controlTable = new dynamodb.Table(this, 'ControlMetadata', {
      tableName: `${prefix}-control-metadata`, partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING }, billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED, pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'expires_at', removalPolicy: transientRemoval
    });
    controlTable.addGlobalSecondaryIndex({ indexName: 'by-status', partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING }, projectionType: dynamodb.ProjectionType.ALL });
    controlTable.addGlobalSecondaryIndex({ indexName: 'by-experiment', partitionKey: { name: 'gsi2pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'gsi2sk', type: dynamodb.AttributeType.STRING }, projectionType: dynamodb.ProjectionType.ALL });

    const distinguishedPoints = new dynamodb.Table(this, 'DistinguishedPoints', {
      tableName: `${prefix}-distinguished-points`, partitionKey: { name: 'scope', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'point', type: dynamodb.AttributeType.STRING }, billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED, pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: environment === 'staging' },
      timeToLiveAttribute: 'expires_at', removalPolicy: transientRemoval
    });

    const queuePairs = Object.fromEntries(['generation', 'evaluation', 'selection', 'execution', 'reduction'].map(taskClass => {
      const dlq = new sqs.Queue(this, `${title(taskClass)}DeadLetterQueue`, {
        queueName: `${prefix}-${taskClass}-dlq`, encryption: sqs.QueueEncryption.SQS_MANAGED,
        retentionPeriod: Duration.days(14), removalPolicy: transientRemoval
      });
      const queue = new sqs.Queue(this, `${title(taskClass)}Queue`, {
        queueName: `${prefix}-${taskClass}`, encryption: sqs.QueueEncryption.SQS_MANAGED,
        receiveMessageWaitTime: Duration.seconds(20), visibilityTimeout: Duration.minutes(15),
        retentionPeriod: Duration.days(4), deadLetterQueue: { queue: dlq, maxReceiveCount: 3 }, removalPolicy: transientRemoval
      });
      return [taskClass, { queue, deadLetterQueue: dlq } satisfies QueuePair];
    })) as Record<string, QueuePair>;

    const transition = this.nodeFunction('TransitionFunction', `${prefix}-transition`, 'transition-handler.ts', controlTable);
    const smoke = this.nodeFunction('SmokeFunction', `${prefix}-smoke`, 'smoke-handler.ts', controlTable);
    transition.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:UpdateItem'], resources: [controlTable.tableArn] }));
    smoke.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:GetItem', 'dynamodb:DeleteItem'],
      resources: [controlTable.tableArn] }));

    const workflowLogs = new logs.LogGroup(this, 'WorkflowLogs', { logGroupName: `/adaptive-rho/${environment}/workflow`,
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: transientRemoval });
    let definition = sfn.Chain.start(this.transitionTask('MarkRunning', transition, 'QUEUED', 'RUNNING'));
    let expected = 'RUNNING';
    for (const taskClass of ['generation', 'evaluation', 'selection', 'execution', 'reduction']) {
      const queued = `${taskClass.toUpperCase()}_QUEUED`;
      const mark = this.transitionTask(`Mark${title(taskClass)}Queued`, transition, expected, queued);
      const dispatch = new tasks.SqsSendMessage(this, `Dispatch${title(taskClass)}`, {
        queue: queuePairs[taskClass].queue,
        integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
        messageBody: sfn.TaskInput.fromObject({ schema_version: '1.0.0', task_class: taskClass,
          task_token: sfn.JsonPath.taskToken, experiment_id: sfn.JsonPath.stringAt('$.experiment_id'),
          input: sfn.JsonPath.objectAt('$') }),
        heartbeatTimeout: sfn.Timeout.duration(Duration.minutes(5)),
        taskTimeout: sfn.Timeout.duration(Duration.hours(6))
      });
      dispatch.addRetry({ errors: ['SQS.AmazonSQSException', 'States.TaskFailed'], interval: Duration.seconds(2),
        backoffRate: 2, maxAttempts: 3 });
      const failed = this.transitionTask(`Mark${title(taskClass)}Failed`, transition, queued, 'FAILED');
      const fail = new sfn.Fail(this, `${title(taskClass)}Failed`, { cause: `${taskClass} task failed` });
      dispatch.addCatch(failed.next(fail), { resultPath: '$.failure' });
      definition = definition.next(mark).next(dispatch);
      expected = queued;
    }
    definition = definition.next(this.transitionTask('MarkSucceeded', transition, expected, 'SUCCEEDED'));

    const workflowRole = new iam.Role(this, 'ExperimentWorkflowRole', { roleName: `${prefix}-experiment-workflow`,
      assumedBy: new iam.ServicePrincipal('states.amazonaws.com') });
    const workflow = new sfn.StateMachine(this, 'ExperimentWorkflow', {
      stateMachineName: `${prefix}-experiment`, definitionBody: sfn.DefinitionBody.fromChainable(definition),
      stateMachineType: sfn.StateMachineType.STANDARD, timeout: Duration.hours(12),
      logs: { destination: workflowLogs, level: sfn.LogLevel.ERROR, includeExecutionData: false },
      tracingEnabled: true, removalPolicy: transientRemoval, role: workflowRole
    });
    Object.values(queuePairs).forEach(pair => pair.queue.grantSendMessages(workflow));

    const smokeWorkflowLogs = new logs.LogGroup(this, 'SmokeWorkflowLogs', { logGroupName: `/adaptive-rho/${environment}/smoke-workflow`,
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: transientRemoval });
    const smokeInvoke = new tasks.LambdaInvoke(this, 'RunControlPlaneSmoke', { lambdaFunction: smoke,
      payload: sfn.TaskInput.fromObject({ execution_id: sfn.JsonPath.stringAt('$$.Execution.Name') }), outputPath: '$.Payload' });
    const smokeWorkflowRole = new iam.Role(this, 'SmokeWorkflowRole', { roleName: `${prefix}-smoke-workflow`,
      assumedBy: new iam.ServicePrincipal('states.amazonaws.com') });
    const smokeWorkflow = new sfn.StateMachine(this, 'SmokeWorkflow', {
      stateMachineName: `${prefix}-control-smoke`, definitionBody: sfn.DefinitionBody.fromChainable(smokeInvoke),
      timeout: Duration.minutes(2), logs: { destination: smokeWorkflowLogs, level: sfn.LogLevel.ALL, includeExecutionData: false },
      tracingEnabled: true, removalPolicy: transientRemoval, role: smokeWorkflowRole
    });

    const apiHandler = this.nodeFunction('ApiFunction', `${prefix}-api`, 'api-handler.ts', controlTable, {
      MAXIMUM_EXPERIMENT_COST_USD: environment === 'dev' ? '1' : '3', MONTHLY_HARD_STOP_USD: '4'
    });
    apiHandler.addEnvironment('WORKFLOW_ARN', workflow.stateMachineArn);
    apiHandler.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:TransactWriteItems'],
      resources: [controlTable.tableArn] }));
    workflow.grantStartExecution(apiHandler);
    workflow.grantExecution(apiHandler, 'states:StopExecution');

    const api = new apigwv2.HttpApi(this, 'ControlApi', { apiName: `${prefix}-control`, createDefaultStage: false });
    const integration = new HttpLambdaIntegration('ControlIntegration', apiHandler);
    const authorizer = new HttpIamAuthorizer();
    api.addRoutes({ path: '/experiments', methods: [apigwv2.HttpMethod.POST], integration, authorizer });
    api.addRoutes({ path: '/experiments/{id}', methods: [apigwv2.HttpMethod.GET], integration, authorizer });
    api.addRoutes({ path: '/experiments/{id}/cancel', methods: [apigwv2.HttpMethod.POST], integration, authorizer });
    const apiAccessLogs = new logs.LogGroup(this, 'ApiAccessLogs', { logGroupName: `/adaptive-rho/${environment}/api-access`,
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: transientRemoval });
    const apiStage = new apigwv2.HttpStage(this, 'ApiStage', { httpApi: api, stageName: environment, autoDeploy: true,
      throttle: { rateLimit: 2, burstLimit: 5 },
      accessLogSettings: { destination: new apigwv2.LogGroupLogDestination(apiAccessLogs),
        format: apigw.AccessLogFormat.custom(JSON.stringify({ requestId: '$context.requestId', routeKey: '$context.routeKey',
          status: '$context.status', responseLength: '$context.responseLength',
          integrationError: '$context.integrationErrorMessage' })) } });

    // API Gateway stores the log-group ARN without the IAM-style :* suffix.
    // Keep the L2 destination binding/dependencies, normalizing only this property.
    (apiStage.node.defaultChild as apigwv2.CfnStage).addPropertyOverride(
      'AccessLogSettings.DestinationArn', Fn.select(0, Fn.split(':*', apiAccessLogs.logGroupArn)));

    const controlClientRole = new iam.Role(this, 'ControlClientRole', { roleName: `${prefix}-control-client`,
      assumedBy: new iam.ArnPrincipal(this.formatArn({ service: 'iam', region: '', resource: 'role',
        resourceName: 'AdaptiveRhoPlatformDeploymentRole' })),
      description: 'SigV4-authenticated control API client; no workload execution permissions' });
    controlClientRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['execute-api:Invoke'],
      resources: [api.arnForExecuteApi('*', '/*', environment)] }));

    const workerRoles: Record<string, iam.Role> = {};
    for (const [taskClass, pair] of Object.entries(queuePairs)) {
      const role = new iam.Role(this, `${title(taskClass)}TaskRole`, { roleName: `${prefix}-${taskClass}-task`,
        assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'), description: `Least-privilege ${taskClass} task role` });
      pair.queue.grantConsumeMessages(role);
      role.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [controlTable.tableArn, `${controlTable.tableArn}/index/*`] }));
      role.addToPrincipalPolicy(new iam.PolicyStatement({
        actions: ['s3:GetBucketLocation', 's3:ListBucket'], resources: [artifacts.bucketArn],
        conditions: { StringLike: { 's3:prefix': [`jobs/${taskClass}/*`] } }
      }));
      role.addToPrincipalPolicy(new iam.PolicyStatement({
        actions: ['s3:AbortMultipartUpload', 's3:DeleteObject', 's3:DeleteObjectVersion', 's3:GetObject',
          's3:GetObjectTagging', 's3:GetObjectVersion', 's3:ListMultipartUploadParts', 's3:PutObject',
          's3:PutObjectTagging'],
        resources: [`${artifacts.bucketArn}/jobs/${taskClass}/*`]
      }));
      if (taskClass === 'execution') role.addToPrincipalPolicy(new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem'],
        resources: [distinguishedPoints.tableArn] }));
      workerRoles[taskClass] = role;
    }

    const dashboard = new cloudwatch.Dashboard(this, 'OperationsDashboard', { dashboardName: `${prefix}-operations` });
    dashboard.addWidgets(new cloudwatch.GraphWidget({ title: 'Workflow and API failures', left: [workflow.metricFailed(), apiHandler.metricErrors()],
      width: 12 }), new cloudwatch.GraphWidget({ title: 'Dead-letter queue depth',
      left: Object.values(queuePairs).map(pair => pair.deadLetterQueue.metricApproximateNumberOfMessagesVisible()), width: 12 }));
    new cloudwatch.Alarm(this, 'WorkflowFailureAlarm', { alarmName: `${prefix}-workflow-failed`, metric: workflow.metricFailed(),
      threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING });
    for (const [taskClass, pair] of Object.entries(queuePairs)) new cloudwatch.Alarm(this, `${title(taskClass)}DlqAlarm`, {
      alarmName: `${prefix}-${taskClass}-dlq-visible`, metric: pair.deadLetterQueue.metricApproximateNumberOfMessagesVisible(),
      threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
    });

    const budgetEmail = new CfnParameter(this, 'BudgetNotificationEmail', { type: 'String', noEcho: true,
      description: 'Out-of-band notification address; never commit its value.', allowedPattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' });
    new budgets.CfnBudget(this, 'EnvironmentBudget', {
      budget: { budgetName: `${prefix}-monthly-5usd`, budgetType: 'COST', timeUnit: 'MONTHLY',
        budgetLimit: { amount: 8, unit: 'USD' }, costFilters: { TagKeyValue: [`user:BudgetScope$AdaptiveRhoPlatform-${environment}`] } },
      notificationsWithSubscribers: [
        { notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 4, thresholdType: 'ABSOLUTE_VALUE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail.valueAsString }] },
        { notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail.valueAsString }] }
      ]
    });

    this.output('EnvironmentName', environment);
    this.output('Region', Aws.REGION);
    this.output('ArtifactBucketName', artifacts.bucketName);
    this.output('ControlTableName', controlTable.tableName);
    this.output('DistinguishedPointTableName', distinguishedPoints.tableName);
    this.output('WorkflowArn', workflow.stateMachineArn);
    if (props.scientificV2) {
      const scientific = new ScientificWorkflowV2(this, 'ScientificV2', controlTable);
      this.output('ScientificV2WorkflowArn', scientific.workflow.stateMachineArn);
      for (const [stage, queue] of Object.entries(scientific.queues)) this.output(`ScientificV2${title(stage)}QueueUrl`, queue.queueUrl);
    }
    this.output('SmokeWorkflowArn', smokeWorkflow.stateMachineArn);
    this.output('ApiUrl', api.apiEndpoint);
    this.output('ControlClientRoleArn', controlClientRole.roleArn);
    for (const [taskClass, pair] of Object.entries(queuePairs)) this.output(`${title(taskClass)}QueueUrl`, pair.queue.queueUrl);
    for (const [taskClass, role] of Object.entries(workerRoles)) this.output(`${title(taskClass)}TaskRoleArn`, role.roleArn);
  }

  private nodeFunction(id: string, functionName: string, entry: string, table: dynamodb.Table,
    environment: Record<string, string> = {}): lambdaNode.NodejsFunction {
    const logGroup = new logs.LogGroup(this, `${id}Logs`, { logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
    const role = new iam.Role(this, `${id}Role`, { roleName: `${functionName}-lambda`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
    logGroup.grantWrite(role);
    role.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'], resources: ['*'] }));
    return new lambdaNode.NodejsFunction(this, id, { functionName, entry: path.join(__dirname, '..', 'lambda', entry),
      runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
      timeout: Duration.seconds(15), tracing: lambda.Tracing.ACTIVE, logGroup, role,
      environment: { CONTROL_TABLE_NAME: table.tableName, ...environment },
      bundling: { minify: true, sourceMap: false, target: 'node22', externalModules: [] }
    });
  }

  private transitionTask(id: string, handler: lambda.IFunction, expected: string, target: string): tasks.LambdaInvoke {
    return new tasks.LambdaInvoke(this, id, { lambdaFunction: handler,
      payload: sfn.TaskInput.fromObject({ experiment_id: sfn.JsonPath.stringAt('$.experiment_id'),
        expected_status: expected, target_status: target, input: sfn.JsonPath.objectAt('$') }), outputPath: '$.Payload',
      retryOnServiceExceptions: true });
  }

  private output(name: string, value: string): void {
    this.runtimeOutputs[name] = value;
    new CfnOutput(this, name, { value, exportName: `${this.stackName}-${name}` });
  }
}

function title(value: string): string { return value.charAt(0).toUpperCase() + value.slice(1); }
