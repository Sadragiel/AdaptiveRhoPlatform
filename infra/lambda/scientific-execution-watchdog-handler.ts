import { ECSClient } from '@aws-sdk/client-ecs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission } from '../lib/durable-execution.js';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { mixedScientificWatchdogTickV2 } from '../lib/scientific-watchdog-v2.js';

/** Opt-in replacement entry point; no independent second watchdog schedule. */
export async function handler() {
  const cluster = process.env.EXECUTION_CLUSTER_ARN;
  if (!cluster || !/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(cluster)
    || /[\r\n]/.test(cluster)) throw new Error('invalid scientific watchdog cluster');
  const options = { region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ecs = new ECSClient(options), dynamo = new DynamoDBClient(options);
  try {
    const doc = DynamoDBDocumentClient.from(dynamo), table = 'adaptive-rho-dev-control-metadata';
    return await mixedScientificWatchdogTickV2(ecs, new DurableAdmission(doc),
      new EpochResultStore(doc, table), new ScientificCampaignStoreV2(doc, table),
      cluster, Math.floor(Date.now() / 1000));
  } finally { ecs.destroy(); dynamo.destroy(); }
}
