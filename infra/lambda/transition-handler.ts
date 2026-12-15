import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const tableName = process.env.CONTROL_TABLE_NAME;
if (!tableName) throw new Error('missing CONTROL_TABLE_NAME');

interface TransitionEvent {
  experiment_id: string;
  target_status: string;
  expected_status: string;
  input: Record<string, unknown>;
}

export async function handler(event: TransitionEvent): Promise<Record<string, unknown>> {
  const now = new Date().toISOString();
  await client.send(new UpdateCommand({
    TableName: tableName,
    Key: { pk: `EXPERIMENT#${event.experiment_id}`, sk: 'METADATA' },
    UpdateExpression: 'SET #status = :target, gsi1pk = :index, updated_at = :now',
    ConditionExpression: '#status = :expected OR #status = :target',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: { ':target': event.target_status, ':expected': event.expected_status,
      ':index': `STATUS#${event.target_status}`, ':now': now }
  }));
  console.log(JSON.stringify({ event: 'metadata_transition', experiment_id: event.experiment_id,
    expected_status: event.expected_status, target_status: event.target_status }));
  return { ...event.input, experiment_id: event.experiment_id, status: event.target_status };
}
