import { randomUUID } from 'node:crypto';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, GetExecutionHistoryCommand, DescribeExecutionCommand } from '@aws-sdk/client-sfn';
import { WorkMessage, WorkIdentity, parseWorkMessage, workKey, contentHash } from './cloud-worker-contract.js';
import { ArtifactTransport, CallbackTransport, ArtifactReference } from './cloud-worker-transports.js';
import { LeaseTransport } from './cloud-worker-leases.js';
import { DurableAdmission, BoundedLauncher } from './durable-execution.js';
import { InputRegistry } from './cloud-worker-inputs.js';
import { mediumProfile, parseMediumInput, readMediumPartitionResult } from './medium-calibration-route.js';
import { usesRunningStopControl } from './medium-calibration-admission.js';
import { fixedStudyIdentity, fixedStudyRowsHash, readFixedStudyShard } from './chapter4-fixed-study.js';
import { setTimeout as wait } from 'node:timers/promises';
import { FixedStudyPhaseStore, tickFixedStudyPhase } from './chapter4-phase-execution.js';
const table = 'adaptive-rho-dev-control-metadata';
const callbackKey = (id: string) => ({ pk: `CALLBACK#${id}`, sk: 'EXECUTION' });
export class ExecutionCoordinator {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly ledger: DurableAdmission,
    private readonly launcher: BoundedLauncher, private readonly artifacts: Pick<ArtifactTransport, 'get' | 'put'>,
    private readonly callback: Pick<CallbackTransport, 'heartbeat' | 'complete' | 'fail'>, private readonly sfn: SFNClient,
    private readonly epochRoute?: { tick(id: string, now: number): Promise<'pending' | 'complete'> }) {}

  private routeEpoch(id: string, now: number) {
    if (!this.epochRoute) throw new Error('epoch coordinator route unavailable');
    return this.epochRoute.tick(id, now);
  }

  async capture(message: WorkMessage, now: number) {
    if (message.taskClass !== 'execution') throw new Error('unsupported coordinator stage');
    const admission = await this.ledger.inspect(message.experimentId);
    if (admission.admission.work.configurationHash !== message.configurationHash) throw new Error('coordinator admission mismatch');
    if (admission.epoch_current !== undefined || admission.epoch_completion !== undefined) return this.routeEpoch(message.experimentId, now);
    const completed = await new LeaseTransport(this.doc, table).inspect(message);
    if (completed?.status === 'COMPLETE') { await this.completeCallback(message, completed.result); return 'complete'; }
    if (admission.cancelled) throw new Error('coordinator admission cancelled');
    await new InputRegistry(this.doc, table).resolve(message);
    // Validate token before persisting it. Only controller IAM can read CALLBACK#.
    await this.callback.heartbeat(message);
    await this.doc.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: table, Key: { pk: `EXPERIMENT#${message.experimentId}`, sk: 'METADATA' },
        ConditionExpression: '#s = :queued AND configuration_hash = :hash', ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':queued': 'EXECUTION_QUEUED', ':hash': message.configurationHash } } },
      { Update: { TableName: table, Key: callbackKey(message.experimentId),
        ConditionExpression: 'attribute_not_exists(configuration_hash) OR configuration_hash = :hash',
        UpdateExpression: 'SET configuration_hash = :hash, task_token = :token, delivered = :false, launch0 = if_not_exists(launch0, :l0), launch1 = if_not_exists(launch1, :l1), attempt0 = if_not_exists(attempt0, :one), attempt1 = if_not_exists(attempt1, :one)',
        ExpressionAttributeValues: { ':hash': message.configurationHash, ':token': message.taskToken,
          ':l0': randomUUID(), ':l1': randomUUID(), ':one': 1, ':false': false } } }
    ] }));
    return this.tick(message.experimentId, now);
  }

  async tick(id: string, now: number): Promise<'pending' | 'complete' | 'absent' | 'failed'> {
    const row = (await this.doc.send(new GetCommand({ TableName: table, Key: callbackKey(id), ConsistentRead: true }))).Item;
    if (!row) return 'absent';
    const admission = await this.ledger.inspect(id);
    if (admission.epoch_current !== undefined || admission.epoch_completion !== undefined) return this.routeEpoch(id, now);
    if (row.delivered === true) return row.failed === true ? 'failed' : 'complete';
    const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution', task_token: row.task_token,
      experiment_id: id, input: { experiment_id: id, configuration_hash: row.configuration_hash } }), 'execution');
    if (admission.admission.work.configurationHash !== message.configurationHash) throw new Error('coordinator scope mismatch');
    const root = await new LeaseTransport(this.doc, table).inspect(message);
    if (root?.status === 'COMPLETE') { await this.completeCallback(message, root.result); await this.markDelivered(message); return 'complete'; }
    const medium = admission.medium_calibration !== undefined;
    const stopControl = medium && id.endsWith('-stop-control');
    const fixed = fixedStudyIdentity(id);
    if (fixed && !medium) throw Error('Fixed study is missing explicit admission');
    const partitions = fixed?.workers === 1 ? [0] as const : [0, 1] as const;
    if ((admission.cancelled && !stopControl) || now >= admission.admission.deadline || await this.ledger.externallyCancelled(id))
      return this.failClosed(message);
    if (fixed?.mode) {
      const input = await new InputRegistry(this.doc, table).resolve(message);
      const data = await this.artifacts.get(message, input), store = new FixedStudyPhaseStore(this.doc, message);
      await this.callback.heartbeat(message);
      const cutoff = Date.now() + 28_000;
      do {
        const time = Math.floor(Date.now()/1000);
        if (time >= admission.admission.deadline || await this.ledger.externallyCancelled(id)) return this.failClosed(message);
        const result = await tickFixedStudyPhase(message, data, store, this.artifacts, this.ledger, this.launcher,
          [row.launch0, row.launch1], time);
        if (result) {
          const artifact = await this.artifacts.put(message, Buffer.from(JSON.stringify({
            schema_version: 'chapter4-fixed-study-phases.1', experiment_id: id, configuration_hash: message.configurationHash,
            image_digest: admission.admission.envelope.imageDigest, input, ...result
          })));
          return this.publishCompletion(message, artifact);
        }
        await wait(1000);
      } while (Date.now() < cutoff);
      return 'pending';
    }
    const parts: ArtifactReference[] = [];
    for (const partition of partitions) {
      const lease = await new LeaseTransport(this.doc, table, partition).inspect(message);
      if (lease?.status === 'COMPLETE') { parts.push(lease.result); continue; }
      const key = `launch${partition}`, attempt = `attempt${partition}`;
      let token = row[key];
      let slot: Record<string, any> | undefined;
      try { slot = await this.ledger.slot(id, token); }
      catch (error) { if (!(error instanceof Error) || error.message !== 'launch reservation absent') throw error; }
      if (slot?.status === 'STOPPED' && (!lease || lease.lease_expires <= now)) {
        if (admission.medium_calibration || row[attempt] >= 3) return this.failClosed(message);
        const replacement = randomUUID();
        await this.doc.send(new UpdateCommand({ TableName: table, Key: callbackKey(id),
          ConditionExpression: '#launch = :old AND #attempt < :max', UpdateExpression: 'SET #launch = :new ADD #attempt :one',
          ExpressionAttributeNames: { '#launch': key, '#attempt': attempt },
          ExpressionAttributeValues: { ':old': token, ':new': replacement, ':one': 1, ':max': 3 } }));
        token = replacement; slot = undefined;
      }
      if (stopControl && admission.cancelled) continue;
      if (!slot) { await this.ledger.reserve(id, token, now, partition); await this.launcher.launch(id, token, now); }
      else if (slot.status === 'RESERVED' && !slot.task_arn && now - slot.reserved_at <= 60
        && (!admission.medium_calibration || slot.launch_requested_at === undefined)) await this.launcher.launch(id, token, now);
    }
    if (parts.length !== partitions.length) { await this.callback.heartbeat(message); return 'pending'; }
    const input = await new InputRegistry(this.doc, table).resolve(message);
    const bytes = await Promise.all(parts.map(ref => this.artifacts.get(message, ref)));
    if (fixed) {
      const payload = await this.artifacts.get(message, input);
      const shards = bytes.map((part, i) => readFixedStudyShard(part, message, payload, i));
      const stopped = await Promise.all(partitions.map(i => this.ledger.slot(id, row[`launch${i}`])));
      if (stopped.some(slot => slot.status !== 'STOPPED')) { await this.callback.heartbeat(message); return 'pending'; }
      const closed = await this.ledger.inspect(id);
      const taskArns = stopped.map(slot => slot.task_arn);
      if (closed.cancelled || closed.active !== 0 || closed.starts !== fixed.workers
        || !taskArns.every(arn => typeof arn === 'string' && arn.startsWith(admission.admission.clusterArn.replace(':cluster/', ':task/') + '/'))
        || new Set(taskArns).size !== fixed.workers) return this.failClosed(message);
      const rows = shards.flatMap(shard => shard.rows).sort((a, b) => a[0] - b[0]);
      if (rows.length !== 64 || rows.some((segment, i) => segment[0] !== i))
        throw Error('Fixed study merged segment inventory mismatch');
      const artifact = await this.artifacts.put(message, Buffer.from(JSON.stringify({
        schema_version: 'chapter4-fixed-study-execution.1', experiment_id: id, configuration_hash: message.configurationHash,
        image_digest: closed.admission.envelope.imageDigest, input, partitions: parts, task_arns: taskArns,
        total_transitions: 64*192, merged_work_sha256: fixedStudyRowsHash(rows),
        work_duration_ns: shards.map(shard => shard.workDurationNs), rss_at_finish_bytes: shards.map(shard => shard.rssAtFinishBytes),
      })));
      return this.publishCompletion(message, artifact);
    }
    if (medium) {
      const image = admission.admission.envelope.imageDigest;
      parseMediumInput(await this.artifacts.get(message, input), message, image);
      const summaries = bytes.map((part, partition) => readMediumPartitionResult(part, message, image, partition));
      const stopped = await Promise.all([row.launch0, row.launch1].map(token => this.ledger.slot(id, token)));
      if (stopped.some(slot => slot.status !== 'STOPPED')) { await this.callback.heartbeat(message); return 'pending'; }
      const taskArns = stopped.map(slot => slot.task_arn);
      const closed = await this.ledger.inspect(id);
      if (closed.active !== 0 || closed.starts !== 2 || !taskArns.every(arn => typeof arn === 'string' && arn.startsWith(admission.admission.clusterArn.replace(':cluster/', ':task/') + '/'))
        || new Set(taskArns).size !== 2) throw Error('stage A capacity or task closure mismatch');
      const runningControl = usesRunningStopControl(id);
      if (stopControl && (closed.cancelled !== !runningControl || stopped.some(slot => slot.ecs_stop_code !== 'UserInitiated')
        || !(await Promise.all(taskArns.map(arn => this.ledger.mediumStopRequested(id, arn, runningControl)))).every(Boolean)))
        return this.failClosed(message);
      const artifact = await this.artifacts.put(message, Buffer.from(JSON.stringify({ schema_version: mediumProfile, experiment_id: id,
        configuration_hash: message.configurationHash, image_digest: image, input, partitions: parts,
        task_arns: taskArns, stop_codes: stopped.map(slot => slot.ecs_stop_code), summaries })));
      return this.publishCompletion(message, artifact);
    }
    const bundles = bytes.map(part => JSON.parse(Buffer.from(part).toString('utf8')));
    const scalars = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const b = bundles[i];
      if (b.schema_version !== '14A.1' || b.experiment_id !== id || b.configuration_hash !== message.configurationHash
        || b.input_sha256 !== input.sha256 || b.partition_index !== i || b.image_digest !== admission.admission.envelope.imageDigest
        || b.code_revision !== bundles[0].code_revision || b.context_sha256 !== bundles[0].context_sha256
        || b.policy_sha256 !== bundles[0].policy_sha256) throw new Error('partition result provenance mismatch');
      const resultBytes = Buffer.from(b.files['result.json'].base64, 'base64');
      const manifestBytes = Buffer.from(b.files['manifest.json'].base64, 'base64');
      const manifest = JSON.parse(manifestBytes.toString('utf8'));
      if (contentHash(resultBytes) !== b.files['result.json'].sha256 || contentHash(manifestBytes) !== b.files['manifest.json'].sha256
        || manifest.result_sha256 !== contentHash(resultBytes) || manifest.configuration_hash !== message.configurationHash
        || manifest.experiment_id !== id || manifest.complete !== true) throw new Error('partition result manifest mismatch');
      const result = JSON.parse(resultBytes.toString('utf8'));
      if (result.experiment_id !== id || result.configuration_hash !== message.configurationHash || typeof result.verified !== 'boolean')
        throw new Error('invalid partition result');
      if (result.verified) { if (typeof result.discrete_log !== 'string' || !/^[0-9]+$/.test(result.discrete_log)) throw new Error('invalid solution result'); scalars.add(result.discrete_log); }
    }
    if (scalars.size > 1) throw new Error('partition solution disagreement');
    const artifact = await this.artifacts.put(message, Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: id,
      configuration_hash: message.configurationHash, image_digest: admission.admission.envelope.imageDigest,
      code_revision: bundles[0].code_revision, input_sha256: input.sha256, context_sha256: bundles[0].context_sha256,
      policy_sha256: bundles[0].policy_sha256, partitions: parts, verified: scalars.size === 1, discrete_log: [...scalars][0] ?? null })));
    return this.publishCompletion(message, artifact);
  }
  private async publishCompletion(message: WorkMessage, artifact: ArtifactReference): Promise<'complete'> {
    await this.doc.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: table, Key: { pk: `EXPERIMENT#${message.experimentId}`, sk: 'METADATA' },
        ConditionExpression: '#s = :queued AND configuration_hash = :hash', ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':queued': 'EXECUTION_QUEUED', ':hash': message.configurationHash } } },
      { Put: { TableName: table, Item: { pk: `EXPERIMENT#${message.experimentId}`, sk: `WORK#${workKey(message)}`, status: 'COMPLETE', result: artifact },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ] }));
    await this.completeCallback(message, artifact); await this.markDelivered(message); return 'complete';
  }
  private async failClosed(message: WorkMessage): Promise<'failed'> {
    await this.ledger.latch(message.experimentId);
    try { await this.callback.fail(message); }
    catch (error) {
      if (!['TaskTimedOut', 'TaskDoesNotExist'].includes((error as Error).name)) throw error;
      const metadata = (await this.doc.send(new GetCommand({ TableName: table,
        Key: { pk: `EXPERIMENT#${message.experimentId}`, sk: 'METADATA' }, ConsistentRead: true }))).Item;
      const arn = metadata?.execution_arn;
      if (typeof arn !== 'string' || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-[a-z-]+:[A-Za-z0-9._-]+$/.test(arn))
        throw new Error('failed callback lacks workflow identity');
      const execution = await this.sfn.send(new DescribeExecutionCommand({ executionArn: arn }));
      if (!['FAILED', 'TIMED_OUT', 'ABORTED'].includes(execution.status ?? ''))
        throw new Error('failed callback is not reconciled');
    }
    await this.doc.send(new UpdateCommand({ TableName: table, Key: callbackKey(message.experimentId),
      ConditionExpression: 'task_token = :token', UpdateExpression: 'SET delivered = :true, failed = :true',
      ExpressionAttributeValues: { ':token': message.taskToken, ':true': true } }));
    return 'failed';
  }
  private async markDelivered(message: WorkMessage) {
    const update = { TableName: table, Key: callbackKey(message.experimentId),
      ConditionExpression: 'task_token = :token', UpdateExpression: 'SET delivered = :true',
      ExpressionAttributeValues: { ':token': message.taskToken, ':true': true } };
    if (fixedStudyIdentity(message.experimentId)) {
      await this.doc.send(new TransactWriteCommand({ TransactItems: [
        { Update: update },
        { Update: { TableName: table, Key: { pk: `ADMISSION#${message.experimentId}`, sk: 'STATE' },
          ConditionExpression: 'active = :zero AND #a.#w.#h = :hash AND attribute_exists(medium_calibration)',
          ExpressionAttributeNames: { '#a': 'admission', '#w': 'work', '#h': 'configurationHash' },
          UpdateExpression: 'SET reconciliation_settled = :true',
          ExpressionAttributeValues: { ':zero': 0, ':hash': message.configurationHash, ':true': true } } },
      ] }));
      return;
    }
    await this.doc.send(new UpdateCommand(update));
  }
  private async completeCallback(message: WorkMessage, artifact: ArtifactReference) {
    await this.artifacts.get(message, artifact);
    try { await this.callback.complete(message, artifact); }
    catch (error) {
      if (!['TaskTimedOut', 'TaskDoesNotExist'].includes((error as Error).name)) throw error;
      // Prove a previous callback was accepted; never silently swallow expiry.
      const row = (await this.doc.send(new GetCommand({ TableName: table,
        Key: { pk: `EXPERIMENT#${message.experimentId}`, sk: 'METADATA' }, ConsistentRead: true }))).Item;
      const arn = row?.execution_arn;
      if (typeof arn !== 'string' || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-[a-z-]+:[A-Za-z0-9._-]+$/.test(arn)) throw new Error('callback reconciliation lacks workflow identity');
      let nextToken: string | undefined, found = false;
      for (let page = 0; page < 100; page++) {
        const history = await this.sfn.send(new GetExecutionHistoryCommand({ executionArn: arn, nextToken, includeExecutionData: true, maxResults: 1000 }));
        for (const event of history.events ?? []) {
          const output = event.taskSucceededEventDetails?.output;
          if (!output) continue;
          let value: any; try { value = JSON.parse(output); } catch { continue; }
          if (value.experiment_id === message.experimentId && value.configuration_hash === message.configurationHash
            && value.artifact?.key === artifact.key && value.artifact?.versionId === artifact.versionId
            && value.artifact?.sha256 === artifact.sha256 && value.artifact?.bytes === artifact.bytes) found = true;
        }
        nextToken = history.nextToken; if (found || !nextToken) break;
      }
      if (!found) throw new Error('callback expiry is not reconciled');
    }
  }
}
