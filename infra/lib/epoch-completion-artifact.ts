import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ArtifactTransport } from './cloud-worker-transports.js';
import { contentHash, workKey } from './cloud-worker-contract.js';
import { inspectEpochCompletionCandidate } from './epoch-completion-candidate.js';
import { inspectEpochCompletionDecision } from './epoch-completion-decision.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Publish the immutable decision under the original workflow identity. No callback. */
export async function publishEpochCompletionArtifact(artifacts: Pick<ArtifactTransport, 'put' | 'get'>,
  ...args: Parameters<typeof inspectEpochCompletionCandidate>) {
  const [doc, table, , , , , , canonicalPlan, wire, now] = args;
  const candidate = await inspectEpochCompletionCandidate(...args), value = JSON.parse(candidate.canonical), b = value.binding;
  const decision = await inspectEpochCompletionDecision(doc, table, b.root);
  if (decision.canonical !== candidate.canonical || decision.sha256 !== candidate.sha256) throw new Error('completion decision changed');
  const work = { experimentId: b.root, configurationHash: b.workflowConfigurationHash, taskClass: 'execution' as const };
  const bytes = Buffer.from(decision.canonical);
  const raw = await artifacts.put(work, bytes);
  const ref = { key: raw.key, versionId: raw.versionId, sha256: raw.sha256, bytes: raw.bytes };
  if (ref.sha256 !== decision.sha256 || ref.bytes !== bytes.length || ref.key !== `${workKey(work)}/objects/${decision.sha256.slice(7)}`
    || typeof ref.versionId !== 'string' || !ref.versionId || ref.versionId === 'null' || ref.versionId.length > 1024 || /[\r\n]/.test(ref.versionId))
    throw new Error('completion artifact reference mismatch');
  if (!Buffer.from(await artifacts.get(work, ref)).equals(bytes)) throw new Error('completion artifact readback mismatch');
  const fresh = await inspectEpochCompletionCandidate(...args);
  if (fresh.canonical !== decision.canonical) throw new Error('completion changed during publication');
  const callbackKey = { pk: 'CALLBACK#' + b.root, sk: 'EXECUTION' };
  const callback = (await doc.send(new GetCommand({ TableName: table, Key: callbackKey, ConsistentRead: true }))).Item;
  if (typeof callback?.task_token !== 'string' || contentHash(Buffer.from(callback.task_token)) !== b.callbackTokenHash)
    throw new Error('completion callback changed');
  const deadline = parseEpochWorkPlan(canonicalPlan, wire).deadline_unix_seconds, timestamp = now();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp >= deadline) throw new Error('completion publication expired');
  await doc.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName: table, Key: { pk: 'ADMISSION#' + b.root, sk: 'STATE' },
      ConditionExpression: 'epoch_completion = :h AND cancelled = :f AND #a = :zero AND epoch_current.wire_hash = :w',
      ExpressionAttributeNames: { '#a': 'active' }, ExpressionAttributeValues: { ':h': decision.sha256, ':f': false, ':zero': 0, ':w': wire } } },
    { ConditionCheck: { TableName: table, Key: { pk: 'ADMISSION#' + b.root, sk: 'EPOCH_COMPLETION' },
      ConditionExpression: 'sha256 = :h AND canonical = :c', ExpressionAttributeValues: { ':h': decision.sha256, ':c': decision.canonical } } },
    { ConditionCheck: { TableName: table, Key: { pk: 'EXPERIMENT#' + b.root, sk: 'METADATA' },
      ConditionExpression: '#s = :s AND configuration_hash = :h AND execution_arn = :a', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'EXECUTION_QUEUED', ':h': b.workflowConfigurationHash, ':a': b.executionArn } } },
    { ConditionCheck: { TableName: table, Key: callbackKey,
      ConditionExpression: 'task_token = :t AND delivered = :f AND configuration_hash = :h AND (attribute_not_exists(failed) OR failed = :f)',
      ExpressionAttributeValues: { ':t': callback.task_token, ':f': false, ':h': b.workflowConfigurationHash } } },
    { Put: { TableName: table, Item: { pk: 'ADMISSION#' + b.root, sk: 'EPOCH_COMPLETION_ARTIFACT',
      version: '14B.completion-artifact.1', decision_sha256: decision.sha256, artifact: ref }, ConditionExpression: 'attribute_not_exists(pk)' } },
  ] }));
  return Object.freeze(ref);
}

/** Historical read-only recovery; not current workflow/callback authority. */
export async function reconcileEpochCompletionArtifact(doc: DynamoDBDocumentClient, table: string, root: string,
  artifacts: Pick<ArtifactTransport, 'get'>) {
  const decision = await inspectEpochCompletionDecision(doc, table, root), b = JSON.parse(decision.canonical).binding;
  const row = (await doc.send(new GetCommand({ TableName: table,
    Key: { pk: 'ADMISSION#' + root, sk: 'EPOCH_COMPLETION_ARTIFACT' }, ConsistentRead: true }))).Item;
  const ref = row?.artifact, work = { experimentId: root, configurationHash: b.workflowConfigurationHash, taskClass: 'execution' as const };
  if (row?.version !== '14B.completion-artifact.1' || row.decision_sha256 !== decision.sha256
    || ref?.sha256 !== decision.sha256 || ref.bytes !== Buffer.byteLength(decision.canonical)
    || ref.key !== `${workKey(work)}/objects/${decision.sha256.slice(7)}` || typeof ref.versionId !== 'string'
    || !ref.versionId || ref.versionId === 'null' || ref.versionId.length > 1024 || /[\r\n]/.test(ref.versionId))
    throw new Error('completion artifact absent or corrupt');
  if (!Buffer.from(await artifacts.get(work, ref)).equals(Buffer.from(decision.canonical)))
    throw new Error('completion artifact readback mismatch');
  return Object.freeze({ key: ref.key as string, versionId: ref.versionId as string, sha256: ref.sha256 as string, bytes: ref.bytes as number });
}
