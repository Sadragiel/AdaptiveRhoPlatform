import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, GetExecutionHistoryCommand } from '@aws-sdk/client-sfn';
import { ArtifactTransport } from './cloud-worker-transports.js';
import { contentHash } from './cloud-worker-contract.js';
import { inspectEpochCompletionDecision } from './epoch-completion-decision.js';
import { reconcileEpochCompletionArtifact } from './epoch-completion-artifact.js';

/** Historical receipt proof only: never sends, launches, or clears a claim. */
export async function inspectEpochCallbackHistory(doc: DynamoDBDocumentClient, table: string, root: string,
  artifacts: Pick<ArtifactTransport, 'get'>, sfn: SFNClient) {
  const decision = await inspectEpochCompletionDecision(doc, table, root), b = JSON.parse(decision.canonical).binding;
  const artifact = await reconcileEpochCompletionArtifact(doc, table, root, artifacts);
  const output = JSON.stringify({ schema_version: '1.0.0', experiment_id: root,
    configuration_hash: b.workflowConfigurationHash, artifact }), outputHash = contentHash(Buffer.from(output));
  const claim = (await doc.send(new GetCommand({ TableName: table,
    Key: { pk: 'ADMISSION#' + root, sk: 'EPOCH_CALLBACK_SEND' }, ConsistentRead: true }))).Item;
  if (!claim || claim.version !== '14B.callback-send.1' || claim.decision_sha256 !== decision.sha256
    || claim.output !== output || claim.output_sha256 !== outputHash || claim.callback_token_hash !== b.callbackTokenHash
    || claim.execution_arn !== b.executionArn || typeof claim.execution_arn !== 'string'
    || /[\r\n]/.test(claim.execution_arn)
    || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-[a-z-]+:[A-Za-z0-9._-]+$/.test(claim.execution_arn)
    || !Number.isSafeInteger(claim.claimed_at) || claim.claimed_at < 0) throw new Error('callback history scope mismatch');
  let nextToken: string | undefined; const seen = new Set<string>();
  for (let page = 0; page < 100; page++) {
    const history = await sfn.send(new GetExecutionHistoryCommand({ executionArn: claim.execution_arn,
      nextToken, includeExecutionData: true, maxResults: 1000 }));
    for (const event of history.events ?? []) {
      if (event.type !== 'TaskSucceeded' || event.taskSucceededEventDetails?.output !== output
        || event.taskSucceededEventDetails.outputDetails?.truncated === true) continue;
      const time = event.timestamp?.getTime();
      if (!Number.isSafeInteger(event.id) || event.id! < 1 || time === undefined || !Number.isFinite(time)
        || time < claim.claimed_at * 1000) continue;
      return Object.freeze({ root, decisionSha256: decision.sha256, outputSha256: outputHash,
        callbackTokenHash: b.callbackTokenHash as string, executionArn: claim.execution_arn as string,
        eventId: event.id!, eventTime: time });
    }
    nextToken = history.nextToken;
    if (!nextToken) throw new Error('callback acceptance not yet proven; do not resend');
    if (seen.has(nextToken)) throw new Error('callback history pagination repeated');
    seen.add(nextToken);
  }
  throw new Error('callback history page limit reached');
}

/** Record receipt only after service-history proof. May run after workflow exit. */
export async function reconcileEpochCallback(...args: Parameters<typeof inspectEpochCallbackHistory>) {
  const [doc, table, root] = args, proof = await inspectEpochCallbackHistory(...args);
  const callbackKey = { pk: 'CALLBACK#' + root, sk: 'EXECUTION' }, ackKey = { pk: 'ADMISSION#' + root, sk: 'EPOCH_CALLBACK_ACK' };
  const callback = (await doc.send(new GetCommand({ TableName: table, Key: callbackKey, ConsistentRead: true }))).Item;
  if (typeof callback?.task_token !== 'string' || contentHash(Buffer.from(callback.task_token)) !== proof.callbackTokenHash)
    throw new Error('callback changed before receipt reconciliation');
  const ack = (await doc.send(new GetCommand({ TableName: table, Key: ackKey, ConsistentRead: true }))).Item;
  if (ack) {
    if (ack.version !== '14B.callback-ack.1' || ack.decision_sha256 !== proof.decisionSha256
      || ack.output_sha256 !== proof.outputSha256 || callback.delivered !== true) throw new Error('callback receipt inconsistent');
    return proof;
  }
  await doc.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName: table, Key: { pk: 'ADMISSION#' + root, sk: 'EPOCH_CALLBACK_SEND' },
      ConditionExpression: 'decision_sha256 = :d AND output_sha256 = :o AND callback_token_hash = :t AND execution_arn = :a',
      ExpressionAttributeValues: { ':d': proof.decisionSha256, ':o': proof.outputSha256, ':t': proof.callbackTokenHash, ':a': proof.executionArn } } },
    { Update: { TableName: table, Key: callbackKey, ConditionExpression: 'task_token = :t',
      UpdateExpression: 'SET delivered = :yes', ExpressionAttributeValues: { ':t': callback.task_token, ':yes': true } } },
    { Put: { TableName: table, Item: { ...ackKey, version: '14B.callback-ack.1', decision_sha256: proof.decisionSha256,
      output_sha256: proof.outputSha256, history_event_id: proof.eventId, history_event_time: proof.eventTime },
      ConditionExpression: 'attribute_not_exists(pk)' } },
  ] }));
  return proof;
}
