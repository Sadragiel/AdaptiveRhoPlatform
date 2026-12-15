import * as path from 'node:path';
import { Duration, RemovalPolicy, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as node,
  aws_logs as logs, aws_sqs as sqs, aws_stepfunctions as sfn, aws_dynamodb as dynamodb } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { scientificStagesV2, ScientificStageV2 } from './scientific-work-contract-v2.js';
import { scientificWorkflowDefinitionV2 } from './scientific-workflow-definition-v2.js';

/** Explicit opt-in dev addition. No schedules, API start grants or task consumers. */
export class ScientificWorkflowV2 extends Construct {
  readonly workflow: sfn.StateMachine;
  readonly queues: Record<ScientificStageV2, sqs.Queue>;
  constructor(scope: Construct, id: string, table: dynamodb.ITable) {
    super(scope, id);
    const prefix = 'adaptive-rho-dev-scientific-v2';
    this.queues = Object.fromEntries(scientificStagesV2.map(stage => {
      const dlq = new sqs.Queue(this, `${stage}Dlq`, { queueName: `${prefix}-${stage}-dlq`, encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true, retentionPeriod: Duration.days(14), removalPolicy: RemovalPolicy.RETAIN });
      const queue = new sqs.Queue(this, `${stage}Queue`, { queueName: `${prefix}-${stage}`, encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true, receiveMessageWaitTime: Duration.seconds(20), visibilityTimeout: Duration.minutes(15),
        retentionPeriod: Duration.days(4), deadLetterQueue: { queue: dlq, maxReceiveCount: 3 }, removalPolicy: RemovalPolicy.RETAIN });
      return [stage, queue];
    })) as Record<ScientificStageV2, sqs.Queue>;
    const gateLogs = new logs.LogGroup(this, 'GateLogs', { logGroupName: `/aws/lambda/${prefix}-gate`,
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.RETAIN });
    const gateRole = new iam.Role(this, 'GateRole', { roleName: `${prefix}-gate`, assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
    gateLogs.grantWrite(gateRole);
    const region = { StringEquals: { 'aws:RequestedRegion': 'us-east-1' }, Null: { 'dynamodb:LeadingKeys': 'false' } };
    gateRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'], resources: [table.tableArn],
      conditions: { ...region, 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['SCIENTIFIC_CAMPAIGN#v2-*', 'ADMISSION#v2-*'] } } }));
    gateRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem'], resources: [table.tableArn],
      conditions: { ...region, 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['SCIENTIFIC_CAMPAIGN#v2-*'] } } }));
    const gate = new node.NodejsFunction(this, 'Gate', { functionName: `${prefix}-gate`,
      entry: path.join(__dirname, '..', 'lambda', 'scientific-workflow-gate-handler.ts'),
      runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
      timeout: Duration.seconds(25), reservedConcurrentExecutions: 2, role: gateRole, logGroup: gateLogs,
      environment: { CONTROL_TABLE_NAME: table.tableName },
      bundling: { minify: true, sourceMap: false, target: 'node22', externalModules: [] } });
    const workflowLogs = new logs.LogGroup(this, 'Logs', { logGroupName: '/adaptive-rho/dev/scientific-v2-workflow',
      retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.RETAIN });
    const role = new iam.Role(this, 'Role', { roleName: `${prefix}-workflow`, assumedBy: new iam.ServicePrincipal('states.amazonaws.com') });
    gate.grantInvoke(role);
    scientificStagesV2.forEach(s => this.queues[s].grantSendMessages(role));
    const urls = Object.fromEntries(scientificStagesV2.map(s => [s, this.queues[s].queueUrl])) as Record<ScientificStageV2, string>;
    this.workflow = new sfn.StateMachine(this, 'Workflow', { stateMachineName: prefix, role,
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromString(JSON.stringify(scientificWorkflowDefinitionV2(urls, gate.functionArn))),
      logs: { destination: workflowLogs, level: sfn.LogLevel.ERROR, includeExecutionData: false }, removalPolicy: RemovalPolicy.RETAIN });
  }
}
