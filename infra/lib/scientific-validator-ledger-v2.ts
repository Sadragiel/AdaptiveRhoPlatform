import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { scientificStagesV2, type ScientificStageV2 } from './scientific-work-contract-v2.js';
import { contentHash } from './cloud-worker-contract.js';
import { validatorGrantKeyV2 } from './scientific-validator-grant-key-v2.js';
import type { ValidatorReceiptV2 } from './scientific-validator-invocation-v2.js';

/** Claim one of six prepaid stage slots. Grant is separately authorized/funded
 * during campaign admission, NOT created here. No timeout takeover, TTL deletion,
 * refund or automatic retry: uncertain invocation stays consumed for reconciliation. */
export class ValidatorInvocationLedgerV2 {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string) {}
  /** Store only after the controller verified exact response bytes and version.
   * Receipt does not itself accept a stage or authorize replay/renewed invocation. */
  async saveReceipt(campaignId:string,stage:ScientificStageV2,grantHash:string,receipt:ValidatorReceiptV2) {
    if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaignId)||!scientificStagesV2.includes(stage)
      ||[grantHash,receipt.payloadHash,receipt.requestHash,receipt.responseHash,receipt.codeHash]
        .some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))
      || !/^[1-9][0-9]*$/.test(receipt.executedVersion)
      || !/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(receipt.functionArn)
      ||!receipt.functionArn.endsWith(':'+receipt.executedVersion))throw new Error('invalid validator receipt');
    if(await this.client.config.maxAttempts()!==1)throw new Error('receipt retries prohibited');
    const canonical=JSON.stringify(receipt);
    await this.client.send(new TransactWriteCommand({TransactItems:[{Update:{TableName:this.table,
      Key:{pk:`SCIENTIFIC_CAMPAIGN#${campaignId}`,sk:`VALIDATOR_INVOCATION#${stage}`},
      UpdateExpression:'SET outcome = :verified, receipt = :receipt, receipt_hash = :hash',
      ConditionExpression:'grant_hash = :grant AND payload_hash = :payload AND code_hash = :code AND function_arn = :function AND outcome = :unknown AND attribute_not_exists(receipt)',
      ExpressionAttributeValues:{':grant':grantHash,':payload':receipt.payloadHash,':code':receipt.codeHash,
        ':function':receipt.functionArn,':unknown':'UNKNOWN',':verified':'VERIFIED',':receipt':canonical,':hash':contentHash(Buffer.from(canonical))}
    }}]}));
  }
  /** Read-only reconciliation. Absent is NOT launch permission; UNKNOWN is not
   * evidence that Lambda ran or did not run. Never infer a safe retry from either. */
  async inspect(campaignId: string, stage: ScientificStageV2, grantHash: string, payloadHash: string) {
    if (!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaignId) || !scientificStagesV2.includes(stage)
      || [grantHash,payloadHash].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))) throw new Error('invalid reconciliation scope');
    const response=await this.client.send(new GetCommand({TableName:this.table,
      Key:{pk:`SCIENTIFIC_CAMPAIGN#${campaignId}`,sk:`VALIDATOR_INVOCATION#${stage}`},ConsistentRead:true}));
    const row=response.Item;
    if (!row) return {status:'ABSENT' as const,retryAuthorized:false as const};
    if(row.version!=='14B.validator-invocation.1'||row.grant_hash!==grantHash||row.payload_hash!==payloadHash
      ||!['UNKNOWN','VERIFIED'].includes(row.outcome)) throw new Error('invocation record mismatched or unsupported');
    if(row.outcome==='VERIFIED'){
      if(typeof row.receipt!=='string'||Buffer.byteLength(row.receipt)>4096
        ||contentHash(Buffer.from(row.receipt))!==row.receipt_hash)throw new Error('corrupt validator receipt');
      const receipt=JSON.parse(row.receipt);
      if(receipt.payloadHash!==payloadHash||receipt.codeHash!==row.code_hash||receipt.functionArn!==row.function_arn)
        throw new Error('receipt binding mismatch');
      return {status:'VERIFIED_RECEIPT' as const,retryAuthorized:false as const,receipt};
    }
    return {status:'CLAIMED_OUTCOME_UNKNOWN' as const,retryAuthorized:false as const};
  }
  async claim(input: { campaignId: string; stage: ScientificStageV2; grantHash: string;
    configurationHash: string; functionArn: string; codeHash: string; scopeHash: string;
    payloadHash: string; now: number; deadline: number }) {
    const { campaignId, stage, grantHash, payloadHash, now, deadline } = input;
    const { configurationHash, functionArn, codeHash, scopeHash } = input;
    if (!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaignId) || !scientificStagesV2.includes(stage)
      || !/^sha256:[a-f0-9]{64}$/.test(grantHash) || !/^sha256:[a-f0-9]{64}$/.test(payloadHash)
      || [configurationHash, codeHash, scopeHash].some(h => !/^sha256:[a-f0-9]{64}$/.test(h))
      || !/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(functionArn)
      || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(deadline) || deadline <= now)
      throw new Error('invalid validator invocation claim');
    if (await this.client.config.maxAttempts() !== 1) throw new Error('validator ledger retries prohibited');
    const pk = `SCIENTIFIC_CAMPAIGN#${campaignId}`;
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: this.table, Key: validatorGrantKeyV2(campaignId),
        ConditionExpression: 'grant_hash = :grant AND funded = :yes AND cancelled = :no AND deadline >= :deadline AND slots = :slots AND configuration_hash = :config AND #plan.functionArn = :function AND #plan.codeHash = :code AND #plan.scopeHash = :scope AND #plan.rateValidUntil >= :deadline',
        ExpressionAttributeNames: { '#plan': 'plan' },
        ExpressionAttributeValues: { ':grant': grantHash, ':yes': true, ':no': false, ':deadline': deadline, ':slots': 6,
          ':config': configurationHash, ':function': functionArn, ':code': codeHash, ':scope': scopeHash } } },
      { Put: { TableName: this.table, Item: { pk, sk: `VALIDATOR_INVOCATION#${stage}`,
        version: '14B.validator-invocation.1', grant_hash: grantHash, payload_hash: payloadHash,
        configuration_hash: configurationHash, function_arn: functionArn, code_hash: codeHash, scope_hash: scopeHash,
        claimed_at: now, deadline, outcome: 'UNKNOWN' }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
}
