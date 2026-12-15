import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { contentHash } from './cloud-worker-contract.js';
import { validatorGrantKeyV2 } from './scientific-validator-grant-key-v2.js';
import { parseScientificWorkV2 } from './scientific-work-contract-v2.js';
import { parseFinalizerRequestV2, type FinalizerRequestV2 } from './scientific-finalizer-request-v2.js';

export interface FinalizerHostScopeV2 {
  campaignId: string;
  configurationHash: string;
  grantHash: string;
  functionArn: string;
}

/** Recipient side effect fence, NOT a billed invocation cap. Caller must reserve
 * before Invoke. A duplicate/uncertain receipt must not run application code.
 * Grant pins come from deployment configuration, never from the request body. */
export async function receiveFinalizerV2<T>(client: DynamoDBDocumentClient, table: string,
  scope: FinalizerHostScopeV2, payload: Uint8Array, invokedFunctionArn: string,
  run: (request: Readonly<FinalizerRequestV2>, signal: AbortSignal) => Promise<T>,
  signal: AbortSignal, clock = () => Math.floor(Date.now()/1000)): Promise<T> {
  scope = { ...scope }; const bytes = Buffer.from(payload);
  const request = parseFinalizerRequestV2(bytes);
  const work = parseScientificWorkV2(request.body,request.stage);
  if (work.experiment_id !== scope.campaignId || work.configuration_hash !== scope.configurationHash
    || !/^sha256:[a-f0-9]{64}$/.test(scope.grantHash)
    || !/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(scope.functionArn)
    || scope.functionArn !== invokedFunctionArn)
    throw new Error('finalizer host binding mismatch');
  const active = () => { signal.throwIfAborted(); const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= request.deadline
      || (request.mode === 'initial' && now >= request.validatorDeadline))
      throw new Error('finalizer recipient deadline expired'); };
  active();
  if (await client.config.maxAttempts() !== 1) throw new Error('finalizer recipient retries prohibited');
  const pk = `SCIENTIFIC_CAMPAIGN#${scope.campaignId}`;
  await client.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName:table,Key:validatorGrantKeyV2(scope.campaignId),
      ConditionExpression:'grant_hash = :grant AND configuration_hash = :config AND funded = :yes AND cancelled = :no AND deadline >= :deadline AND #plan.finalizer.functionArn = :function AND #plan.finalizer.maxInvocations = :slots',
      ExpressionAttributeNames:{'#plan':'plan'},ExpressionAttributeValues:{':grant':scope.grantHash,
        ':config':scope.configurationHash,':yes':true,':no':false,':deadline':request.deadline,
        ':function':scope.functionArn,':slots':12} } },
    { Update: { TableName:table,Key:{pk,sk:`FINALIZER_DISPATCH#${request.stage}#${request.mode}`},
      ConditionExpression:'grant_hash = :grant AND payload_hash = :payload AND function_arn = :function AND deadline = :deadline AND #outcome = :unknown AND attribute_not_exists(recipient_claimed)',
      UpdateExpression:'SET recipient_claimed = :yes',ExpressionAttributeNames:{'#outcome':'outcome'},
      ExpressionAttributeValues:{':grant':scope.grantHash,':payload':contentHash(bytes),':function':scope.functionArn,
        ':deadline':request.deadline,':unknown':'UNKNOWN',':yes':true} } },
  ] }), { abortSignal:signal });
  active();
  return run(request,signal);
}
