import { ECSClient } from '@aws-sdk/client-ecs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DurableAdmission, BoundedLauncher } from './durable-execution.js';
import { ArtifactTransport, CallbackTransport } from './cloud-worker-transports.js';
import { ExecutionCoordinator } from './execution-coordinator.js';
import { EpochCompletionRoute } from './epoch-completion-route.js';
export function coordinatorRuntime() {
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ecs = new ECSClient(options), dynamo = new DynamoDBClient(options), s3 = new S3Client(options), sfn = new SFNClient(options);
  const doc = DynamoDBDocumentClient.from(dynamo), ledger = new DurableAdmission(doc);
  const launcher = new BoundedLauncher(ecs, ledger, { taskDefinitionArn: process.env.WORKER_TASK_DEFINITION_ARN ?? '',
    securityGroupId: process.env.WORKER_SECURITY_GROUP_ID ?? '', subnetIds: (process.env.WORKER_SUBNET_IDS ?? '').split(',') });
  const bucket = process.env.ARTIFACT_BUCKET;
  if (!bucket || !/^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/.test(bucket)) throw new Error('invalid coordinator bucket');
  const artifacts = new ArtifactTransport(s3, bucket);
  const coordinator = new ExecutionCoordinator(doc, ledger, launcher, artifacts, new CallbackTransport(sfn), sfn,
    new EpochCompletionRoute(doc, 'adaptive-rho-dev-control-metadata', artifacts, sfn));
  return { coordinator, ledger, ecs, close() { ecs.destroy(); dynamo.destroy(); s3.destroy(); sfn.destroy(); } };
}
