import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactGetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { DeliveryProbePlan, runDeliveryProbe, validateProbePlan, probePlanHash } from '../lib/delivery-probe.js';
import { isExecutionSmokeQueueUrl } from '../lib/execution-smoke-route.js';

export async function handler(event: unknown) {
  let dynamo: DynamoDBClient | undefined, sqs: SQSClient | undefined;
  try {
    const plan: DeliveryProbePlan = JSON.parse(process.env.DELIVERY_PROBE_PLAN ?? 'null');
    validateProbePlan(plan);
    const queue = process.env.DELIVERY_PROBE_QUEUE ?? '';
    if (!isExecutionSmokeQueueUrl(queue))
      return { status: 'refused', acknowledged: 0 };
    const options = { region: 'us-east-1', maxAttempts: 1,
      requestHandler: { connectionTimeout: 2000, requestTimeout: 4000 } };
    dynamo = new DynamoDBClient(options); sqs = new SQSClient(options);
    const doc = DynamoDBDocumentClient.from(dynamo), sender = sqs;
    const TableName = 'adaptive-rho-dev-control-metadata';
    const Key = { pk: `PROBE#${plan.experimentId}`, sk: 'DELIVERY' };
    return await runDeliveryProbe(plan, event, {
      now: () => Math.floor(Date.now() / 1000),
      async snapshot() {
        const result = await doc.send(new TransactGetCommand({ TransactItems: [
          { pk: `CALLBACK#${plan.experimentId}`, sk: 'EXECUTION' },
          { pk: `ADMISSION#${plan.experimentId}`, sk: 'STATE' },
          { pk: `EXPERIMENT#${plan.experimentId}`, sk: 'METADATA' }
        ].map(Key => ({ Get: { TableName, Key } })) }));
        return { callback: result.Responses?.[0].Item, admission: result.Responses?.[1].Item,
          metadata: result.Responses?.[2].Item };
      },
      async claim(hash) {
        await doc.send(new PutCommand({ TableName, Item: { ...Key, plan_hash: hash, status: 'CLAIMED',
          claimed_at: Math.floor(Date.now() / 1000) }, ConditionExpression: 'attribute_not_exists(pk)' }));
      },
      async send(body, delaySeconds) {
        return (await sender.send(new SendMessageCommand({ QueueUrl: queue, MessageBody: body,
          DelaySeconds: delaySeconds }))).MessageId ?? '';
      },
      async receipt(index, messageId) {
        await doc.send(new UpdateCommand({ TableName, Key,
          ConditionExpression: 'plan_hash = :hash AND attribute_not_exists(#receipt)',
          UpdateExpression: 'SET #receipt = :value', ExpressionAttributeNames: { '#receipt': `receipt${index}` },
          ExpressionAttributeValues: { ':hash': probePlanHash(plan), ':value': messageId } }));
      }
    });
  } catch { return { status: 'refused', acknowledged: 0 }; }
  finally { dynamo?.destroy(); sqs?.destroy(); }
}
