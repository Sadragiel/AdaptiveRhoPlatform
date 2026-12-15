import { DynamoDBDocumentClient, GetCommand, TransactGetCommand, TransactWriteCommand, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { contentHash, workKey } from './cloud-worker-contract.js';
import { ArtifactReference } from './cloud-worker-transports.js';
import { EpochResultExpectation, verifyEpochResult } from './epoch-result.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { parseScientificBundle } from './scientific-worker.js';

export type EpochExecutionExpectation = Omit<EpochResultExpectation, 'resultSha256'>;
function key(root: string, token: string, prefix: string) {
  if (typeof root !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || typeof token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token) || /[\r\n]/.test(token))
    throw new Error('invalid result store identity');
  return { pk: `ADMISSION#${root}`, sk: `${prefix}#${token}` };
}
function validate(e: EpochExecutionExpectation, input: Uint8Array) {
  key(e.rootAdmissionId, e.launchToken, 'EXPECTED');
  const plan = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
  if (!Number.isSafeInteger(e.partitionIndex) || e.partitionIndex < 0 || e.partitionIndex >= plan.logical_partitions
    || [e.workerDllSha256, e.imageDigest, e.inputSha256].some(h => typeof h !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(h) || /[\r\n]/.test(h))
    || input.byteLength > 12 * 1024 * 1024 || contentHash(input) !== e.inputSha256) throw new Error('invalid prepared expectation');
  const parsed = parseScientificBundle(input, { experimentId: plan.experiment_id, configurationHash: plan.configuration_hash, taskClass: 'execution' }, e.codeRevision);
  if (parsed.bundle.settings.distinguished_bits !== plan.distinguished_bits) throw new Error('prepared input differs from plan');
  return plan;
}

/** Verified result acceptance for insert-only initial assignments, NOT lease ack,
 * task termination or capacity release. Expectations must be pinned before launch. */
export class EpochResultStore {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string) {
    if (!/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid result table');
  }
  private guards(e: EpochExecutionExpectation, now: number, preparing: boolean): NonNullable<TransactWriteCommandInput['TransactItems']> {
    const p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    if (!Number.isSafeInteger(now) || now < 0 || now >= p.deadline_unix_seconds) throw new Error('result acceptance deadline elapsed');
    return [
      { ConditionCheck: { TableName: this.table, Key: { pk: `ADMISSION#${e.rootAdmissionId}`, sk: 'STATE' },
        ConditionExpression: 'cancelled = :false AND epoch_current.wire_hash = :wire AND epoch_current.campaign = :campaign AND #a.#d = :deadline AND #a.envelope.imageDigest = :image',
        ExpressionAttributeNames: { '#a': 'admission', '#d': 'deadline' },
        ExpressionAttributeValues: { ':false': false, ':wire': e.wireHash, ':campaign': p.campaign_id, ':deadline': p.deadline_unix_seconds, ':image': e.imageDigest } } },
      { ConditionCheck: { TableName: this.table, Key: key(e.rootAdmissionId, e.launchToken, 'LAUNCH'),
        ConditionExpression: '#v = :v AND #token = :token AND wire_plan_hash = :wire AND partition_index = :partition AND experiment_id = :experiment AND configuration_hash = :config AND ' +
          (preparing ? '#s = :reserved AND attribute_not_exists(task_arn)' : '(#s = :reserved OR #s = :stopped)'),
        ExpressionAttributeNames: { '#v': 'version', '#token': 'token', '#s': 'status' },
        ExpressionAttributeValues: { ':v': '14B.epoch-slot.1', ':token': e.launchToken, ':wire': e.wireHash, ':partition': e.partitionIndex,
          ':experiment': p.experiment_id, ':config': p.configuration_hash, ':reserved': 'RESERVED', ...(!preparing ? { ':stopped': 'STOPPED' } : {}) } } },
      { ConditionCheck: { TableName: this.table, Key: { pk: `EPOCH_CAMPAIGN#${p.campaign_id}`, sk: `PARTITION#${p.epoch_id}#${e.partitionIndex}` },
        ConditionExpression: '#token = :token AND wire_plan_hash = :wire AND root_admission_id = :root', ExpressionAttributeNames: { '#token': 'token' },
        ExpressionAttributeValues: { ':token': e.launchToken, ':wire': e.wireHash, ':root': e.rootAdmissionId } } },
    ];
  }
  async prepare(expected: EpochExecutionExpectation, input: Uint8Array, now: number) {
    // Explicit allowlist excludes arbitrary caller payloads from persistence.
    const e: EpochExecutionExpectation = { canonicalPlan: expected.canonicalPlan, wireHash: expected.wireHash, rootAdmissionId: expected.rootAdmissionId,
      launchToken: expected.launchToken, partitionIndex: expected.partitionIndex, codeRevision: expected.codeRevision,
      workerDllSha256: expected.workerDllSha256, imageDigest: expected.imageDigest, inputSha256: expected.inputSha256 };
    validate(e, input); const canonical = JSON.stringify(e);
    await this.doc.send(new TransactWriteCommand({ TransactItems: [...this.guards(e, now, true),
      { Put: { TableName: this.table, Item: { ...key(e.rootAdmissionId, e.launchToken, 'EXPECTED'), version: '14B.expected-result.1',
        canonical, sha256: contentHash(Buffer.from(canonical)) }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
  private async expected(root: string, token: string) {
    const { Item: row } = await this.doc.send(new GetCommand({ TableName: this.table, Key: key(root, token, 'EXPECTED'), ConsistentRead: true }));
    if (!row || row.version !== '14B.expected-result.1' || typeof row.canonical !== 'string' || row.canonical.length > 8192
      || contentHash(Buffer.from(row.canonical)) !== row.sha256) throw new Error('expected result absent or corrupt');
    const e = JSON.parse(row.canonical) as EpochExecutionExpectation;
    if (e.rootAdmissionId !== root || e.launchToken !== token) throw new Error('expected result identity mismatch');
    const p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    if (!Number.isSafeInteger(e.partitionIndex) || e.partitionIndex < 0 || e.partitionIndex >= p.logical_partitions
      || typeof e.codeRevision !== 'string' || !/^[0-9a-f]{40}$/.test(e.codeRevision) || /[\r\n]/.test(e.codeRevision)
      || [e.inputSha256, e.imageDigest, e.workerDllSha256].some(h => typeof h !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(h) || /[\r\n]/.test(h)))
      throw new Error('invalid persisted expectation');
    return { e, hash: row.sha256 as string };
  }
  async record(root: string, token: string, input: Uint8Array, output: Uint8Array, artifact: ArtifactReference, now: number) {
    if (input.byteLength > 12 * 1024 * 1024 || output.byteLength > 5 * 1024 * 1024) throw new Error('result artifacts exceed bounds');
    const ref = { key: artifact.key, versionId: artifact.versionId, sha256: artifact.sha256, bytes: artifact.bytes };
    const inputCopy = Buffer.from(input), outputCopy = Buffer.from(output);
    const { e, hash } = await this.expected(root, token); const p = validate(e, inputCopy);
    if (ref.key !== `${workKey({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' })}/objects/${ref.sha256.slice(7)}`
      || typeof ref.versionId !== 'string' || !ref.versionId || ref.versionId === 'null' || ref.versionId.length > 1024
      || ref.bytes !== outputCopy.length) throw new Error('invalid output artifact reference');
    const verified = verifyEpochResult(inputCopy, outputCopy, { ...e, resultSha256: ref.sha256 });
    await this.doc.send(new TransactWriteCommand({ TransactItems: [...this.guards(e, now, false),
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'EXPECTED'), ConditionExpression: 'sha256 = :hash', ExpressionAttributeValues: { ':hash': hash } } },
      { Put: { TableName: this.table, Item: { ...key(root, token, 'VERIFIED_RESULT'), version: '14B.accepted-result.1',
        expectation_hash: hash, artifact: ref, verified }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
  /** Read-only verification against pinned expectations, before artifact publication.
   * Not a current-epoch authorization: record must still perform its transaction. */
  async verify(root: string, token: string, input: Uint8Array, output: Uint8Array) {
    if (input.byteLength > 12 * 1024 * 1024 || output.byteLength > 5 * 1024 * 1024) throw new Error('result artifacts exceed bounds');
    const inputCopy = Buffer.from(input), outputCopy = Buffer.from(output);
    const { e } = await this.expected(root, token), p = validate(e, inputCopy);
    return { work: { experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' as const },
      verified: verifyEpochResult(inputCopy, outputCopy, { ...e, resultSha256: contentHash(outputCopy) }) };
  }
  async inspectionExpectation(root: string, token: string): Promise<Readonly<EpochExecutionExpectation>> {
    return Object.freeze((await this.expected(root, token)).e);
  }
  async verifyInput(root: string, token: string, input: Uint8Array) {
    if (input.byteLength > 12 * 1024 * 1024) throw new Error('input exceeds bounds');
    const bytes = Buffer.from(input), { e } = await this.expected(root, token), p = validate(e, bytes);
    return { experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' as const };
  }
  private inputReference(e: EpochExecutionExpectation, artifact: ArtifactReference) {
    const p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    if (!artifact || artifact.sha256 !== e.inputSha256
      || artifact.key !== `${workKey({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' })}/objects/${e.inputSha256.slice(7)}`
      || typeof artifact.versionId !== 'string' || !artifact.versionId || artifact.versionId === 'null'
      || artifact.versionId.length > 1024 || /[\r\n]/.test(artifact.versionId)
      || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || artifact.bytes > 12 * 1024 * 1024)
      throw new Error('invalid pinned input reference');
    return { key: artifact.key, versionId: artifact.versionId, sha256: artifact.sha256, bytes: artifact.bytes };
  }
  async pinInput(root: string, token: string, input: Uint8Array, artifact: ArtifactReference, now: number) {
    if (input.byteLength > 12 * 1024 * 1024) throw new Error('input exceeds bounds');
    const bytes = Buffer.from(input), refCopy = { ...artifact };
    const { e, hash } = await this.expected(root, token); validate(e, bytes);
    const ref = this.inputReference(e, refCopy);
    if (ref.bytes !== bytes.length) throw new Error('input length mismatch');
    const canonical = JSON.stringify(ref);
    await this.doc.send(new TransactWriteCommand({ TransactItems: [...this.guards(e, now, true),
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'EXPECTED'), ConditionExpression: 'sha256 = :hash',
        ExpressionAttributeValues: { ':hash': hash } } },
      { Put: { TableName: this.table, Item: { ...key(root, token, 'PINNED_INPUT'), version: '14B.pinned-input.1',
        expectation_hash: hash, canonical, sha256: contentHash(Buffer.from(canonical)) }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
  async inspectInput(root: string, token: string): Promise<ArtifactReference> {
    const { e, hash } = await this.expected(root, token);
    const { Item } = await this.doc.send(new GetCommand({ TableName: this.table, Key: key(root, token, 'PINNED_INPUT'), ConsistentRead: true }));
    if (!Item || Item.version !== '14B.pinned-input.1' || Item.expectation_hash !== hash
      || typeof Item.canonical !== 'string' || Item.canonical.length > 4096
      || contentHash(Buffer.from(Item.canonical)) !== Item.sha256) throw new Error('pinned input absent or corrupt');
    const ref = this.inputReference(e, JSON.parse(Item.canonical));
    if (JSON.stringify(ref) !== Item.canonical) throw new Error('noncanonical input reference');
    return Object.freeze(ref);
  }
  /** Persist/recheck the same dispatch request before a future sender. No ECS I/O.
   * Caller constructs the reviewed request; this is not a general launch API. */
  async pinDispatch(root: string, token: string, canonicalRequest: string, now: number) {
    return this.dispatchGate(root, token, canonicalRequest, now);
  }
  /** Insert-only right to ONE send attempt. Lost commit reply must not send/retry. */
  async claimDispatch(root: string, token: string, canonicalRequest: string, sdkRequest: string, definitionHash: string, now: number) {
    if (typeof sdkRequest !== 'string' || sdkRequest.length > 16384 || JSON.stringify(JSON.parse(sdkRequest)) !== sdkRequest
      || !/^sha256:[a-f0-9]{64}$/.test(definitionHash) || /[\r\n]/.test(definitionHash))
      throw new Error('invalid dispatch claim evidence');
    const sdk = JSON.parse(sdkRequest), intent = JSON.parse(canonicalRequest);
    if (sdk.cluster !== intent.cluster || sdk.taskDefinition !== intent.task_definition || sdk.clientToken !== token
      || sdk.startedBy !== token || sdk.count !== 1 || sdk.launchType !== 'FARGATE'
      || !Number.isSafeInteger(intent.deadline) || now >= intent.deadline)
      throw new Error('dispatch claim request mismatch or expired');
    return this.dispatchGate(root, token, canonicalRequest, now, { sdkRequest, definitionHash });
  }
  private async dispatchGate(root: string, token: string, canonicalRequest: string, now: number,
    send?: { sdkRequest: string; definitionHash: string }) {
    if (typeof canonicalRequest !== 'string' || canonicalRequest.length > 8192
      || JSON.stringify(JSON.parse(canonicalRequest)) !== canonicalRequest) throw new Error('noncanonical dispatch request');
    const { e, hash } = await this.expected(root, token);
    const input = await this.inspectInput(root, token), inputCanonical = JSON.stringify(input);
    const request = JSON.parse(canonicalRequest);
    if (request.schema_version !== '14B.dispatch-intent.1' || request.root_admission_id !== root
      || request.launch_token !== token || request.wire_plan_hash !== e.wireHash
      || JSON.stringify(request.input) !== inputCanonical) throw new Error('dispatch request scope mismatch');
    const requestHash = contentHash(Buffer.from(canonicalRequest));
    const Key = key(root, token, 'DISPATCH_INTENT');
    const { Item } = await this.doc.send(new GetCommand({ TableName: this.table, Key, ConsistentRead: true }));
    if (Item && (Item.version !== '14B.dispatch-intent.1' || Item.canonical !== canonicalRequest
      || Item.sha256 !== requestHash || Item.expectation_hash !== hash)) throw new Error('dispatch request changed');
    if (send && !Item) throw new Error('dispatch must be pinned before send claim');
    const guards = this.guards(e, now, true);
    const slot = guards[1].ConditionCheck!;
    slot.ConditionExpression += ' AND reserved_at BETWEEN :oldest AND :now';
    slot.ExpressionAttributeValues = { ...slot.ExpressionAttributeValues, ':oldest': Math.max(0, now - 60), ':now': now };
    await this.doc.send(new TransactWriteCommand({ TransactItems: [...guards,
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'EXPECTED'), ConditionExpression: 'sha256 = :hash',
        ExpressionAttributeValues: { ':hash': hash } } },
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'PINNED_INPUT'), ConditionExpression: 'sha256 = :hash AND expectation_hash = :expected',
        ExpressionAttributeValues: { ':hash': contentHash(Buffer.from(inputCanonical)), ':expected': hash } } },
      { ConditionCheck: { TableName: this.table, Key: { pk: 'WATCHDOG', sk: 'HEALTH' },
        ConditionExpression: 'last_success BETWEEN :oldest AND :now', ExpressionAttributeValues: { ':oldest': Math.max(0, now - 90), ':now': now } } },
      Item ? { ConditionCheck: { TableName: this.table, Key, ConditionExpression: 'sha256 = :hash AND expectation_hash = :expected',
        ExpressionAttributeValues: { ':hash': requestHash, ':expected': hash } } }
      : { Put: { TableName: this.table, Item: { ...Key, version: '14B.dispatch-intent.1', canonical: canonicalRequest,
        sha256: requestHash, expectation_hash: hash }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ...(send ? [{ Put: { TableName: this.table, Item: { ...key(root, token, 'SEND_CLAIM'),
        version: '14B.send-claim.1', dispatch_hash: requestHash, expectation_hash: hash,
        sdk_request: send.sdkRequest, sdk_request_hash: contentHash(Buffer.from(send.sdkRequest)),
        definition_hash: send.definitionHash, claimed_at: now }, ConditionExpression: 'attribute_not_exists(pk)' } }] : []),
    ] }));
    return requestHash;
  }
  async inspectDispatch(root: string, token: string) {
    const { e, hash } = await this.expected(root, token), input = await this.inspectInput(root, token);
    const { Item } = await this.doc.send(new GetCommand({ TableName: this.table, Key: key(root, token, 'DISPATCH_INTENT'), ConsistentRead: true }));
    if (!Item || Item.version !== '14B.dispatch-intent.1' || Item.expectation_hash !== hash
      || typeof Item.canonical !== 'string' || Item.canonical.length > 8192
      || contentHash(Buffer.from(Item.canonical)) !== Item.sha256) throw new Error('dispatch intent absent or corrupt');
    const request = JSON.parse(Item.canonical);
    if (JSON.stringify(request) !== Item.canonical || request.schema_version !== '14B.dispatch-intent.1'
      || request.root_admission_id !== root || request.launch_token !== token || request.wire_plan_hash !== e.wireHash
      || JSON.stringify(request.input) !== JSON.stringify(input)) throw new Error('dispatch intent identity mismatch');
    return { canonical: Item.canonical as string, sha256: Item.sha256 as string };
  }
  /** One process attempt per launch token; uncertain claim must NOT be retried. */
  async claimWorker(root: string, token: string, taskArn: string, now: number) {
    const { e, hash } = await this.expected(root, token), dispatch = await this.inspectDispatch(root, token);
    const request = JSON.parse(dispatch.canonical);
    if (typeof taskArn !== 'string' || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/.test(taskArn)
      || /[\r\n]/.test(taskArn) || typeof request.cluster !== 'string'
      || !taskArn.startsWith(request.cluster.replace(':cluster/', ':task/') + '/')
      || !Number.isSafeInteger(request.deadline) || now >= request.deadline) throw new Error('worker task scope or deadline invalid');
    const guards = this.guards(e, now, false), slot = guards[1].ConditionCheck!;
    slot.ConditionExpression += ' AND #s = :reserved AND task_arn = :arn';
    slot.ExpressionAttributeValues = { ...slot.ExpressionAttributeValues, ':arn': taskArn };
    await this.doc.send(new TransactWriteCommand({ TransactItems: [...guards,
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'EXPECTED'), ConditionExpression: 'sha256 = :h', ExpressionAttributeValues: { ':h': hash } } },
      { ConditionCheck: { TableName: this.table, Key: key(root, token, 'DISPATCH_INTENT'), ConditionExpression: 'sha256 = :h', ExpressionAttributeValues: { ':h': dispatch.sha256 } } },
      { Put: { TableName: this.table, Item: { ...key(root, token, 'WORKER_CLAIM'), version: '14B.worker-claim.1',
        task_arn: taskArn, dispatch_hash: dispatch.sha256, claimed_at: now }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
  /** Read-only coherent snapshot for an already claimed worker, not capacity release. */
  async assertWorkerCurrent(root: string, token: string, taskArn: string, now: number) {
    const { e, hash } = await this.expected(root, token), p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    if (!Number.isSafeInteger(now) || now < 0 || now >= p.deadline_unix_seconds) throw new Error('worker expired');
    const keys = [{ pk: `ADMISSION#${root}`, sk: 'STATE' }, key(root, token, 'LAUNCH'), key(root, token, 'WORKER_CLAIM'),
      key(root, token, 'DISPATCH_INTENT'), key(root, token, 'EXPECTED'), key(root, token, 'PINNED_INPUT'),
      { pk: `EPOCH_CAMPAIGN#${p.campaign_id}`, sk: `PARTITION#${p.epoch_id}#${e.partitionIndex}` }];
    const response = await this.doc.send(new TransactGetCommand({ TransactItems: keys.map(Key => ({ Get: { TableName: this.table, Key } })) }));
    const [state, slot, claim, dispatch, expected, input, assignment] = (response.Responses ?? []).map(x => x.Item);
    if (!state || state.cancelled !== false || state.epoch_current?.wire_hash !== e.wireHash || state.epoch_current?.campaign !== p.campaign_id
      || state.admission?.deadline !== p.deadline_unix_seconds || state.admission?.envelope?.imageDigest !== e.imageDigest
      || slot?.version !== '14B.epoch-slot.1' || slot.status !== 'RESERVED' || slot.task_arn !== taskArn || slot.token !== token
      || slot.wire_plan_hash !== e.wireHash || slot.partition_index !== e.partitionIndex || slot.experiment_id !== p.experiment_id
      || slot.configuration_hash !== p.configuration_hash || claim?.version !== '14B.worker-claim.1' || claim.task_arn !== taskArn
      || expected?.sha256 !== hash || dispatch?.version !== '14B.dispatch-intent.1' || dispatch.expectation_hash !== hash
      || typeof dispatch.canonical !== 'string' || dispatch.canonical.length > 8192
      || contentHash(Buffer.from(dispatch.canonical)) !== dispatch.sha256 || claim.dispatch_hash !== dispatch.sha256
      || input?.version !== '14B.pinned-input.1' || input.expectation_hash !== hash
      || typeof input.canonical !== 'string' || input.canonical.length > 4096 || contentHash(Buffer.from(input.canonical)) !== input.sha256
      || assignment?.token !== token || assignment.root_admission_id !== root || assignment.wire_plan_hash !== e.wireHash)
      throw new Error('worker assignment no longer current');
    const request = JSON.parse(dispatch.canonical);
    if (!Number.isSafeInteger(request.deadline) || now >= request.deadline || request.root_admission_id !== root
      || request.launch_token !== token || request.wire_plan_hash !== e.wireHash || JSON.stringify(request.input) !== input.canonical)
      throw new Error('worker dispatch no longer current');
  }
  async inspect(root: string, token: string) {
    const expected = await this.expected(root, token);
    const { Item } = await this.doc.send(new GetCommand({ TableName: this.table, Key: key(root, token, 'VERIFIED_RESULT'), ConsistentRead: true }));
    if (!Item || Item.version !== '14B.accepted-result.1' || Item.expectation_hash !== expected.hash
      || Item.verified?.launchToken !== token || Item.verified?.wireHash !== expected.e.wireHash
      || Item.verified?.partitionIndex !== expected.e.partitionIndex || typeof Item.verified?.reportedVerified !== 'boolean'
      || typeof Item.artifact?.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(Item.artifact.sha256)
      || Item.verified?.resultSha256 !== Item.artifact?.sha256) throw new Error('accepted result absent or inconsistent');
    return Item;
  }
}
