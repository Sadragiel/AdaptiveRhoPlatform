import { ECSClient } from '@aws-sdk/client-ecs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission } from '../lib/durable-execution.js';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { epochWatchdogTick } from '../lib/epoch-watchdog.js';
export async function handler() {
  const cluster = process.env.EXECUTION_CLUSTER_ARN;
  if (!cluster) throw new Error('watchdog cluster missing');
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ecs = new ECSClient(options), dynamo = new DynamoDBClient(options);
  try {
    const now = Math.floor(Date.now() / 1000);
    const doc = DynamoDBDocumentClient.from(dynamo), ledger = new DurableAdmission(doc);
    return await epochWatchdogTick(ecs, ledger, new EpochResultStore(doc, 'adaptive-rho-dev-control-metadata'), cluster, now);
  }
  finally { ecs.destroy(); dynamo.destroy(); }
}
