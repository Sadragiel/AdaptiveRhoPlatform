import { DynamoDBDocumentClient, GetCommand, TransactGetCommand, TransactWriteCommand,
  TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { inspectEpochCompletionCandidate } from './epoch-completion-candidate.js';
import { contentHash } from './cloud-worker-contract.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Commit once after fresh inspection. An uncertain response is propagated;
 * read-only reconciliation is separate. This never invokes a callback. */
export async function commitEpochCompletionDecision(...args: Parameters<typeof inspectEpochCompletionCandidate>) {
  const [doc, table, , , , , , canonicalPlan, wire, now] = args;
  const candidate = await inspectEpochCompletionCandidate(...args);
  const value = JSON.parse(candidate.canonical), b = value.binding, rootPk = 'ADMISSION#' + b.root;
  const plan = parseEpochWorkPlan(canonicalPlan, wire);
  const callbackKey = { pk: 'CALLBACK#' + b.root, sk: 'EXECUTION' };
  const callback = (await doc.send(new GetCommand({ TableName: table, Key: callbackKey, ConsistentRead: true }))).Item;
  if (typeof callback?.task_token !== 'string' || contentHash(Buffer.from(callback.task_token)) !== b.callbackTokenHash)
    throw new Error('completion callback changed');
  const timestamp = now();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp >= plan.deadline_unix_seconds
    || Buffer.byteLength(candidate.canonical) > 65536) throw new Error('completion decision out of bounds');
  const items: NonNullable<TransactWriteCommandInput['TransactItems']> = [
    { Update: { TableName: table, Key: { pk: rootPk, sk: 'STATE' },
      ConditionExpression: 'attribute_not_exists(epoch_completion) AND cancelled = :f AND #a = :zero AND epoch_current.wire_hash = :w AND epoch_current.campaign = :c AND epoch_current.epoch_id = :e AND epoch_current.experiment_id = :x AND admission.#d = :d',
      UpdateExpression: 'SET epoch_completion = :h', ExpressionAttributeNames: { '#a': 'active', '#d': 'deadline' },
      ExpressionAttributeValues: { ':f': false, ':zero': 0, ':w': wire, ':c': b.campaign, ':e': b.epoch, ':x': b.experiment,
        ':d': plan.deadline_unix_seconds, ':h': candidate.sha256 } } },
    { ConditionCheck: { TableName: table, Key: { pk: 'EXPERIMENT#' + b.root, sk: 'METADATA' },
      ConditionExpression: '#s = :s AND configuration_hash = :h AND execution_arn = :arn', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'EXECUTION_QUEUED', ':h': b.workflowConfigurationHash, ':arn': b.executionArn } } },
    { ConditionCheck: { TableName: table, Key: callbackKey,
      ConditionExpression: 'task_token = :t AND configuration_hash = :h AND delivered = :f AND (attribute_not_exists(failed) OR failed = :f)',
      ExpressionAttributeValues: { ':t': callback.task_token, ':h': b.workflowConfigurationHash, ':f': false } } },
  ];
  for (const p of value.completion.partitions) {
    items.push({ ConditionCheck: { TableName: table,
      Key: { pk: 'EPOCH_CAMPAIGN#' + b.campaign, sk: 'PARTITION#' + b.epoch + '#' + p.partition },
      ConditionExpression: '#t = :t AND root_admission_id = :r AND wire_plan_hash = :w', ExpressionAttributeNames: { '#t': 'token' },
      ExpressionAttributeValues: { ':t': p.token, ':r': b.root, ':w': wire } } });
    items.push({ ConditionCheck: { TableName: table, Key: { pk: rootPk, sk: 'LAUNCH#' + p.token },
      ConditionExpression: '#s = :s AND wire_plan_hash = :w AND partition_index = :i', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'STOPPED', ':w': wire, ':i': p.partition } } });
    items.push({ ConditionCheck: { TableName: table, Key: { pk: rootPk, sk: 'VERIFIED_RESULT#' + p.token },
      ConditionExpression: 'artifact = :a AND verified = :v', ExpressionAttributeValues: { ':a': p.artifact, ':v': p.verified } } });
  }
  items.push({ Put: { TableName: table, Item: { pk: rootPk, sk: 'EPOCH_COMPLETION',
    version: '14B.completion-decision.1', canonical: candidate.canonical, sha256: candidate.sha256, committed_at: timestamp },
    ConditionExpression: 'attribute_not_exists(pk)' } });
  // No ClientRequestToken: repeated attempts must not be mistaken for new authority.
  await doc.send(new TransactWriteCommand({ TransactItems: items }));
  return candidate;
}

/** Reconcile an ambiguous commit without changing any records or sending callbacks. */
export async function inspectEpochCompletionDecision(doc: DynamoDBDocumentClient, table: string, root: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || !/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid completion decision scope');
  const response = await doc.send(new TransactGetCommand({ TransactItems: ['STATE', 'EPOCH_COMPLETION'].map(sk =>
    ({ Get: { TableName: table, Key: { pk: 'ADMISSION#' + root, sk } } })) }));
  const [state, row] = (response.Responses ?? []).map(r => r.Item);
  if (!row || row.version !== '14B.completion-decision.1' || typeof row.canonical !== 'string'
    || Buffer.byteLength(row.canonical) > 65536 || contentHash(Buffer.from(row.canonical)) !== row.sha256
    || state?.epoch_completion !== row.sha256) throw new Error('completion decision absent or corrupt');
  const value = JSON.parse(row.canonical);
  if (value.schema_version !== '14B.completion-candidate.1' || value.binding?.root !== root)
    throw new Error('completion decision identity mismatch');
  return Object.freeze({ canonical: row.canonical as string, sha256: row.sha256 as string });
}
