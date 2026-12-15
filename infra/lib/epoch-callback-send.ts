import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { ArtifactTransport, CallbackTransport } from './cloud-worker-transports.js';
import { contentHash, parseWorkMessage } from './cloud-worker-contract.js';
import { inspectEpochCompletionCandidate } from './epoch-completion-candidate.js';
import { inspectEpochCompletionDecision } from './epoch-completion-decision.js';
import { reconcileEpochCompletionArtifact } from './epoch-completion-artifact.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** At most one SDK send attempt per root. Uncertainty never authorizes retry. */
export async function sendEpochCompletionCallback(sfn: SFNClient, artifacts: Pick<ArtifactTransport, 'get'>,
  ...args: Parameters<typeof inspectEpochCompletionCandidate>) {
  if (await sfn.config.maxAttempts() !== 1) throw new Error('callback SDK retries must be disabled');
  const [doc, table, , , , , , canonicalPlan, wire, now] = args;
  const candidate = await inspectEpochCompletionCandidate(...args), b = JSON.parse(candidate.canonical).binding;
  const decision = await inspectEpochCompletionDecision(doc, table, b.root);
  if (candidate.canonical !== decision.canonical) throw new Error('callback decision changed');
  const artifact = await reconcileEpochCompletionArtifact(doc, table, b.root, artifacts);
  const callbackKey = { pk: 'CALLBACK#' + b.root, sk: 'EXECUTION' }, rootPk = 'ADMISSION#' + b.root;
  const row = (await doc.send(new GetCommand({ TableName: table, Key: callbackKey, ConsistentRead: true }))).Item;
  if (typeof row?.task_token !== 'string' || contentHash(Buffer.from(row.task_token)) !== b.callbackTokenHash)
    throw new Error('callback token changed');
  const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution',
    experiment_id: b.root, task_token: row.task_token,
    input: { experiment_id: b.root, configuration_hash: b.workflowConfigurationHash } }), 'execution');
  const output = JSON.stringify({ schema_version: '1.0.0', experiment_id: b.root,
    configuration_hash: b.workflowConfigurationHash, artifact });
  const timestamp = now(), deadline = parseEpochWorkPlan(canonicalPlan, wire).deadline_unix_seconds;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp >= deadline) throw new Error('callback deadline expired');
  const claimKey = { pk: rootPk, sk: 'EPOCH_CALLBACK_SEND' };
  await doc.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName: table, Key: { pk: rootPk, sk: 'STATE' },
      ConditionExpression: 'epoch_completion = :h AND cancelled = :f AND #a = :zero AND epoch_current.wire_hash = :w',
      ExpressionAttributeNames: { '#a': 'active' }, ExpressionAttributeValues: { ':h': decision.sha256, ':f': false, ':zero': 0, ':w': wire } } },
    { ConditionCheck: { TableName: table, Key: { pk: 'EXPERIMENT#' + b.root, sk: 'METADATA' },
      ConditionExpression: '#s = :s AND configuration_hash = :h AND execution_arn = :a', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'EXECUTION_QUEUED', ':h': b.workflowConfigurationHash, ':a': b.executionArn } } },
    { ConditionCheck: { TableName: table, Key: callbackKey,
      ConditionExpression: 'task_token = :t AND delivered = :f AND configuration_hash = :h AND (attribute_not_exists(failed) OR failed = :f)',
      ExpressionAttributeValues: { ':t': message.taskToken, ':f': false, ':h': b.workflowConfigurationHash } } },
    { ConditionCheck: { TableName: table, Key: { pk: rootPk, sk: 'EPOCH_COMPLETION_ARTIFACT' },
      ConditionExpression: 'decision_sha256 = :h AND artifact = :a', ExpressionAttributeValues: { ':h': decision.sha256, ':a': artifact } } },
    { Put: { TableName: table, Item: { ...claimKey, version: '14B.callback-send.1', decision_sha256: decision.sha256,
      callback_token_hash: b.callbackTokenHash, execution_arn: b.executionArn, output, output_sha256: contentHash(Buffer.from(output)),
      claimed_at: timestamp }, ConditionExpression: 'attribute_not_exists(pk)' } },
  ] }));
  // If the claim reply is lost, execution never reaches this point. A fresh read
  // also detects cancellation while the claim was being persisted.
  const fresh = await inspectEpochCompletionCandidate(...args);
  if (fresh.canonical !== decision.canonical) throw new Error('callback scope changed after claim');
  try { await new CallbackTransport(sfn).complete(message, artifact); }
  catch { throw new Error('callback response uncertain; reconcile workflow history, do not resend'); }
  // Successful service response is not confused with successful receipt storage.
  await doc.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName: table, Key: claimKey,
      ConditionExpression: 'decision_sha256 = :h AND output_sha256 = :o',
      ExpressionAttributeValues: { ':h': decision.sha256, ':o': contentHash(Buffer.from(output)) } } },
    { Update: { TableName: table, Key: callbackKey, ConditionExpression: 'task_token = :t',
      UpdateExpression: 'SET delivered = :yes', ExpressionAttributeValues: { ':t': message.taskToken, ':yes': true } } },
    { Put: { TableName: table, Item: { pk: rootPk, sk: 'EPOCH_CALLBACK_ACK', version: '14B.callback-ack.1',
      decision_sha256: decision.sha256, output_sha256: contentHash(Buffer.from(output)) }, ConditionExpression: 'attribute_not_exists(pk)' } },
  ] }));
  return Object.freeze({ acknowledged: true as const, decisionSha256: decision.sha256 });
}
