import { ECSClient } from '@aws-sdk/client-ecs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { BoundedLauncher, DurableAdmission } from '../lib/durable-execution.js';
// IAM-invoked controller adapter. Registrations and immutable inputs must already
// exist. A stable UUID is REQUIRED for reconciliation after a lost invocation.
export async function handler(event: { experiment_id: string; launch_token: string; action: 'launch' | 'confirm-stopped' }) {
  if (!event || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(event.experiment_id)
    || !/^[a-f0-9-]{36}$/.test(event.launch_token) || !['launch', 'confirm-stopped'].includes(event.action)) throw new Error('invalid launch event');
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ecs = new ECSClient(options), dynamo = new DynamoDBClient(options);
  try {
    const ledger = new DurableAdmission(DynamoDBDocumentClient.from(dynamo));
    const launcher = new BoundedLauncher(ecs, ledger, { taskDefinitionArn: process.env.WORKER_TASK_DEFINITION_ARN ?? '',
      securityGroupId: process.env.WORKER_SECURITY_GROUP_ID ?? '', subnetIds: (process.env.WORKER_SUBNET_IDS ?? '').split(',') });
    if (event.action === 'confirm-stopped') { await launcher.confirmStopped(event.experiment_id, event.launch_token); return { confirmed: true }; }
    const now = Math.floor(Date.now() / 1000);
    try { await ledger.reserve(event.experiment_id, event.launch_token, now); }
    catch { await ledger.slot(event.experiment_id, event.launch_token); } // Existing slot only; launch revalidates expiry/latch.
    return { task_arn: await launcher.launch(event.experiment_id, event.launch_token, now) };
  } finally { ecs.destroy(); dynamo.destroy(); }
}
