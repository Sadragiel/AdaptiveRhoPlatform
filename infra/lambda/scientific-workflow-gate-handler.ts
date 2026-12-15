import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { scientificWorkflowGateV2 } from '../lib/scientific-workflow-gate-v2.js';
export async function handler(event: unknown) {
  if (process.env.CONTROL_TABLE_NAME !== 'adaptive-rho-dev-control-metadata') throw new Error('invalid scientific gate table');
  const raw = new DynamoDBClient({ region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } });
  try { return await scientificWorkflowGateV2(event, new ScientificCampaignStoreV2(DynamoDBDocumentClient.from(raw), process.env.CONTROL_TABLE_NAME)); }
  catch { throw new Error('Scientific workflow gate refused; reconcile durable state'); }
  finally { raw.destroy(); }
}
