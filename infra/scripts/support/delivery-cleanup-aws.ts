import { PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { StopTaskCommand } from '@aws-sdk/client-ecs';
import { StopExecutionCommand } from '@aws-sdk/client-sfn';
import { cleanupDelivery, DeliveryCleanupScope, DeliveryCleanupView } from './delivery-cleanup.js';
type Port = { send(command: any): Promise<any> };
/** Only called with explicit cleanup authority. Durable once claim prevents a
 * resumed process repeating a partially acknowledged pass. Existing watchdog
 * remains responsible for independent reconciliation; never release/refund.
 */
export async function cleanupDeliveryAws(scope: DeliveryCleanupScope, inspect: () => Promise<DeliveryCleanupView>,
  ddb: Port, ecs: Port, sfn: Port, clock: () => number, approvedExperimentId: string) {
  const TableName = 'adaptive-rho-dev-control-metadata', pk = `ADMISSION#${scope.experimentId}`;
  const workflowArn = `arn:aws:states:us-east-1:${scope.clusterArn.split(':')[4]}:execution:adaptive-rho-dev-execution-smoke:${scope.experimentId}`;
  return cleanupDelivery(scope, {
    inspect,
    async claimOnce() {
      try {
        await ddb.send(new PutCommand({ TableName, Item: { pk, sk: 'CLEANUP#DELIVERY_ONCE',
          kind: 'DELIVERY_CLEANUP_INTENT_V1', envelope_hash: scope.envelopeHash, requested_at: clock() },
          ConditionExpression: 'attribute_not_exists(pk)' }));
        return true;
      } catch (e) { if ((e as Error).name === 'ConditionalCheckFailedException') return false; throw e; }
    },
    async latchAdmission() {
      await ddb.send(new UpdateCommand({ TableName, Key: { pk, sk: 'STATE' },
        ConditionExpression: 'envelope_hash = :hash AND #kind = :kind',
        UpdateExpression: 'SET cancelled = :true', ExpressionAttributeNames: { '#kind': 'kind' },
        ExpressionAttributeValues: { ':hash': scope.envelopeHash, ':kind': 'ADMISSION', ':true': true } }));
    },
    async stopTask(task) { await ecs.send(new StopTaskCommand({ cluster: scope.clusterArn, task,
      reason: 'Approved bounded delivery-test cleanup' })); },
    async stopWorkflow() { await sfn.send(new StopExecutionCommand({ executionArn: workflowArn,
      error: 'BoundedDeliveryCleanup' })); }
  }, clock, approvedExperimentId);
}
