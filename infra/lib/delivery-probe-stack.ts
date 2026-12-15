import { Aws, Stack, StackProps, Duration, RemovalPolicy, aws_iam as iam, aws_lambda as lambda,
  aws_lambda_nodejs as nodejs, aws_logs as logs } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as path from 'node:path';
import { DeliveryProbePlan, validateProbePlan } from './delivery-probe.js';
import { EXECUTION_SMOKE_QUEUE } from './execution-smoke-route.js';

/** Opt-in only. Not included in any deployment entry point. */
export class DeliveryProbeStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { plan: DeliveryProbePlan }) {
    if (props.env?.region !== 'us-east-1' || (props.env.account !== undefined && !/^[0-9]{12}$/.test(props.env.account)))
      throw new Error('probe requires explicit approved regional account');
    validateProbePlan(props.plan);
    super(scope, id, props);
    // Unbound offline synthesis uses AWS::AccountId, never a committed account ID.
    // Deployment preflight must independently verify the actual caller/account.
    const plan = props.plan, account = props.env.account ?? Aws.ACCOUNT_ID;
    const table = `arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`;
    const queue = `arn:aws:sqs:us-east-1:${account}:${EXECUTION_SMOKE_QUEUE}`;
    const expiry = { DateLessThan: { 'aws:CurrentTime': new Date(plan.expiresAt * 1000).toISOString() },
      StringEquals: { 'aws:RequestedRegion': 'us-east-1' } };
    const role = new iam.Role(this, 'Role', { roleName: 'adaptive-rho-dev-delivery-probe',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
    role.addToPolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem'], resources: [table],
      conditions: { ...expiry, 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [
        `CALLBACK#${plan.experimentId}`, `ADMISSION#${plan.experimentId}`, `EXPERIMENT#${plan.experimentId}`] } } }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem', 'dynamodb:UpdateItem'], resources: [table],
      conditions: { ...expiry, 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [`PROBE#${plan.experimentId}`] } } }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [queue], conditions: expiry }));
    const group = new logs.LogGroup(this, 'Logs', { logGroupName: '/adaptive-rho/dev/delivery-probe',
      retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.RETAIN });
    role.addToPolicy(new iam.PolicyStatement({ actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/delivery-probe:log-stream:*`] }));
    new nodejs.NodejsFunction(this, 'Function', { functionName: 'adaptive-rho-dev-delivery-probe', role,
      entry: path.join(__dirname, '../lambda/delivery-probe-handler.ts'), runtime: lambda.Runtime.NODEJS_22_X,
      bundling: { externalModules: [] }, timeout: Duration.seconds(60), memorySize: 256,
      reservedConcurrentExecutions: 1, logGroup: group,
      environment: { DELIVERY_PROBE_PLAN: JSON.stringify(plan),
        DELIVERY_PROBE_QUEUE: `https://sqs.us-east-1.amazonaws.com/${account}/${EXECUTION_SMOKE_QUEUE}` } });
  }
}
