import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, StartExecutionCommand, StopExecutionCommand } from '@aws-sdk/client-sfn';
import { isExperimentId, isIdempotentReplay, mayRequestCancellation, parseSubmission, type Submission } from './contracts.js';

const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const stepFunctions = new SFNClient({});
const tableName = required('CONTROL_TABLE_NAME');
const workflowArn = required('WORKFLOW_ARN');
const maximumCost = Number(required('MAXIMUM_EXPERIMENT_COST_USD'));
const monthlyHardStop = Number(required('MONTHLY_HARD_STOP_USD'));

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function response(statusCode: number, body: object): APIGatewayProxyResultV2 {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

function experimentId(event: APIGatewayProxyEventV2): string | undefined {
  return event.pathParameters?.id;
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  try {
    const route = event.routeKey;
    if (route === 'POST /experiments') return await submit(event);
    if (route === 'GET /experiments/{id}') return await status(experimentId(event));
    if (route === 'POST /experiments/{id}/cancel') return await cancel(experimentId(event));
    return response(404, { error: 'not_found' });
  } catch (error) {
    console.error(JSON.stringify({ event: 'api_error', request_id: event.requestContext.requestId, error: String(error) }));
    return response(500, { error: 'internal_error', request_id: event.requestContext.requestId });
  }
}

async function submit(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  let submission;
  try {
    submission = parseSubmission(JSON.parse(event.body ?? 'null'), maximumCost);
  } catch (error) {
    return response(400, { error: 'invalid_submission', detail: String(error) });
  }
  const now = new Date().toISOString();
  const key = { pk: `EXPERIMENT#${submission.experiment_id}`, sk: 'METADATA' };
  const budgetKey = `ADMITTED_SPEND#${now.slice(0, 7)}`;
  try {
    await documentClient.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: tableName, Item: { ...key, entity_type: 'experiment', ...submission,
        status: 'QUEUED', created_at: now, updated_at: now, gsi1pk: 'STATUS#QUEUED', gsi1sk: now },
        ConditionExpression: 'attribute_not_exists(pk)' } },
      { Update: { TableName: tableName, Key: { pk: 'CONTROL', sk: budgetKey },
        UpdateExpression: 'SET admitted_usd = if_not_exists(admitted_usd, :zero) + :cost, updated_at = :now',
        ConditionExpression: 'attribute_not_exists(admitted_usd) OR admitted_usd <= :remaining',
        ExpressionAttributeValues: { ':zero': 0, ':cost': submission.estimated_cost_usd,
          ':remaining': monthlyHardStop - submission.estimated_cost_usd, ':now': now } } }
    ] }));
  } catch (error) {
    const existing = await documentClient.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
    if (isIdempotentReplay(existing.Item?.idempotency_key, submission.idempotency_key)) {
      if (!existing.Item?.execution_arn && existing.Item?.status === 'QUEUED') return await start(submission, key);
      return response(200, existing.Item!);
    }
    console.warn(JSON.stringify({ event: 'admission_rejected', experiment_id: submission.experiment_id, error: String(error) }));
    return response(409, { error: existing.Item ? 'experiment_exists' : 'budget_or_admission_rejected' });
  }
  return await start(submission, key);
}

async function start(submission: Submission, key: Record<string, string>): Promise<APIGatewayProxyResultV2> {
  const execution = await stepFunctions.send(new StartExecutionCommand({ stateMachineArn: workflowArn,
    name: `${submission.experiment_id}-${submission.idempotency_key}`.slice(0, 80), input: JSON.stringify(submission) }));
  await documentClient.send(new UpdateCommand({ TableName: tableName, Key: key,
    UpdateExpression: 'SET execution_arn = :arn, updated_at = :now',
    ExpressionAttributeValues: { ':arn': execution.executionArn, ':now': new Date().toISOString() } }));
  return response(202, { ...submission, status: 'QUEUED', execution_arn: execution.executionArn });
}

async function status(id: string | undefined): Promise<APIGatewayProxyResultV2> {
  if (!isExperimentId(id)) return response(400, { error: 'invalid_experiment_id' });
  const result = await documentClient.send(new GetCommand({ TableName: tableName,
    Key: { pk: `EXPERIMENT#${id}`, sk: 'METADATA' }, ConsistentRead: true }));
  return result.Item ? response(200, result.Item) : response(404, { error: 'not_found' });
}

async function cancel(id: string | undefined): Promise<APIGatewayProxyResultV2> {
  if (!isExperimentId(id)) return response(400, { error: 'invalid_experiment_id' });
  const key = { pk: `EXPERIMENT#${id}`, sk: 'METADATA' };
  const current = await documentClient.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
  if (!current.Item) return response(404, { error: 'not_found' });
  if (!mayRequestCancellation(String(current.Item.status))) return response(200, current.Item);
  if (current.Item.execution_arn) await stepFunctions.send(new StopExecutionCommand({ executionArn: String(current.Item.execution_arn), cause: 'user cancellation' }));
  const updated = await documentClient.send(new UpdateCommand({ TableName: tableName, Key: key,
    UpdateExpression: 'SET #status = :cancelled, gsi1pk = :index, updated_at = :now',
    ConditionExpression: 'attribute_exists(pk) AND #status = :current', ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: { ':current': current.Item.status, ':cancelled': 'CANCELLED',
      ':index': 'STATUS#CANCELLED', ':now': new Date().toISOString() },
    ReturnValues: 'ALL_NEW' }));
  return response(202, updated.Attributes ?? {});
}
