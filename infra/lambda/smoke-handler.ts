import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const tableName = process.env.CONTROL_TABLE_NAME;
if (!tableName) throw new Error('missing CONTROL_TABLE_NAME');

export async function handler(event: { execution_id?: string }): Promise<Record<string, unknown>> {
  const executionId = event.execution_id ?? 'manual';
  const key = { pk: `SMOKE#${executionId}`, sk: 'CONTROL' };
  await client.send(new PutCommand({ TableName: tableName, Item: { ...key, status: 'CREATED' },
    ConditionExpression: 'attribute_not_exists(pk)' }));
  await client.send(new UpdateCommand({ TableName: tableName, Key: key,
    UpdateExpression: 'SET #status = :complete', ConditionExpression: '#status = :created',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: { ':created': 'CREATED', ':complete': 'COMPLETE' } }));
  const stored = await client.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
  if (stored.Item?.status !== 'COMPLETE') throw new Error('smoke transition failed');
  await client.send(new DeleteCommand({ TableName: tableName, Key: key }));
  return { schema_version: '1.0.0', execution_id: executionId, status: 'SUCCEEDED' };
}
