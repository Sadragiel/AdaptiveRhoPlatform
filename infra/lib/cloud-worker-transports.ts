import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { SQSClient, ReceiveMessageCommand, ChangeMessageVisibilityCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { SFNClient, SendTaskHeartbeatCommand, SendTaskSuccessCommand, SendTaskFailureCommand } from '@aws-sdk/client-sfn';
import { WorkIdentity, WorkMessage, TaskClass, contentHash, parseWorkMessage, workKey } from './cloud-worker-contract.js';

export interface ArtifactReference { key: string; versionId: string; sha256: string; bytes: number }
export class ArtifactTransport {
  constructor(private readonly client: S3Client, private readonly bucket: string, private readonly maxBytes = 16 * 1024 * 1024) {
    if (!bucket || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw new Error('invalid artifact transport');
  }
  private validate(identity: WorkIdentity, ref: ArtifactReference): void {
    if (!/^sha256:[a-f0-9]{64}$/.test(ref.sha256) || ref.key !== `${workKey(identity)}/objects/${ref.sha256.slice(7)}`
      || !ref.versionId || ref.versionId === 'null' || !Number.isSafeInteger(ref.bytes) || ref.bytes < 0 || ref.bytes > this.maxBytes)
      throw new Error('invalid artifact reference');
  }
  private async read(identity: WorkIdentity, key: string, versionId?: string) {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, VersionId: versionId }));
    if (!response.Body || (response.ContentLength !== undefined && response.ContentLength > this.maxBytes)) throw new Error('artifact too large or absent');
    const chunks: Uint8Array[] = []; let length = 0;
    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      if (!(chunk instanceof Uint8Array)) throw new Error('invalid artifact stream');
      length += chunk.byteLength;
      if (length > this.maxBytes) throw new Error('artifact exceeds byte limit');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const ref = { key, versionId: response.VersionId ?? '', sha256: contentHash(bytes), bytes: bytes.length };
    this.validate(identity, ref);
    if (versionId !== undefined && ref.versionId !== versionId) throw new Error('artifact version mismatch');
    return { ref, bytes };
  }
  async get(identity: WorkIdentity, ref: ArtifactReference): Promise<Uint8Array> {
    this.validate(identity, ref);
    const result = await this.read(identity, ref.key, ref.versionId);
    if (result.ref.sha256 !== ref.sha256 || result.ref.bytes !== ref.bytes) throw new Error('artifact integrity mismatch');
    return result.bytes;
  }
  async put(identity: WorkIdentity, bytes: Uint8Array): Promise<ArtifactReference> {
    if (bytes.byteLength > this.maxBytes) throw new Error('artifact exceeds byte limit');
    const sha256 = contentHash(bytes), key = `${workKey(identity)}/objects/${sha256.slice(7)}`;
    try {
      const result = await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes,
        IfNoneMatch: '*', ServerSideEncryption: 'AES256', ContentType: 'application/octet-stream',
        ChecksumSHA256: Buffer.from(sha256.slice(7), 'hex').toString('base64') }));
      const ref = { key, versionId: result.VersionId ?? '', sha256, bytes: bytes.length };
      this.validate(identity, ref); return ref;
    } catch (error) {
      if ((error as { name?: string }).name !== 'PreconditionFailed') throw error;
      // Another attempt wrote this hash first. Verify, never overwrite.
      const existing = await this.read(identity, key);
      if (existing.ref.sha256 !== sha256 || existing.ref.bytes !== bytes.length) throw new Error('artifact collision or corruption');
      return existing.ref;
    }
  }
}

export interface Delivery { message: WorkMessage; readonly receiptHandle: string }
export class QueueTransport {
  constructor(private readonly client: SQSClient, private readonly queueUrl: string, private readonly taskClass: TaskClass) {
    if (!/^https:\/\/sqs\.us-east-1\.amazonaws\.com\/[0-9]{12}\/adaptive-rho-dev-/.test(queueUrl)
      || !queueUrl.endsWith(`/adaptive-rho-dev-${taskClass}`)) throw new Error('unapproved worker queue');
  }
  async receive(): Promise<Delivery | undefined> {
    const result = await this.client.send(new ReceiveMessageCommand({ QueueUrl: this.queueUrl,
      MaxNumberOfMessages: 1, WaitTimeSeconds: 20, VisibilityTimeout: 60 }));
    const raw = result.Messages?.[0]; if (!raw) return undefined;
    if (!raw.Body || !raw.ReceiptHandle) throw new Error('incomplete queue delivery');
    const delivery = { message: parseWorkMessage(raw.Body, this.taskClass) } as Delivery;
    Object.defineProperty(delivery, 'receiptHandle', { value: raw.ReceiptHandle, enumerable: false });
    return Object.freeze(delivery);
  }
  async heartbeat(delivery: Delivery): Promise<void> {
    await this.client.send(new ChangeMessageVisibilityCommand({ QueueUrl: this.queueUrl, ReceiptHandle: delivery.receiptHandle, VisibilityTimeout: 60 }));
  }
  // Call only after durable completion AND callback acknowledgement/reconciliation.
  async acknowledge(delivery: Delivery): Promise<void> {
    await this.client.send(new DeleteMessageCommand({ QueueUrl: this.queueUrl, ReceiptHandle: delivery.receiptHandle }));
  }
}
export class CallbackTransport {
  constructor(private readonly client: SFNClient) {}
  async heartbeat(message: WorkMessage): Promise<void> {
    await this.client.send(new SendTaskHeartbeatCommand({ taskToken: message.taskToken }));
  }
  async complete(message: WorkMessage, artifact: ArtifactReference): Promise<void> {
    if (!/^sha256:[a-f0-9]{64}$/.test(artifact.sha256)
      || artifact.key !== `${workKey(message)}/objects/${artifact.sha256.slice(7)}`
      || !artifact.versionId || artifact.versionId === 'null' || !Number.isSafeInteger(artifact.bytes)
      || artifact.bytes < 0 || artifact.bytes > 16 * 1024 * 1024) throw new Error('callback artifact scope mismatch');
    await this.client.send(new SendTaskSuccessCommand({ taskToken: message.taskToken,
      output: JSON.stringify({ schema_version: '1.0.0', experiment_id: message.experimentId,
        configuration_hash: message.configurationHash, artifact }) }));
  }
  async fail(message: WorkMessage): Promise<void> {
    // Fixed error classification: SDK/process messages may contain tokens or paths.
    await this.client.send(new SendTaskFailureCommand({ taskToken: message.taskToken, error: 'WorkerFailed', cause: 'Bounded worker failed; inspect sanitized experiment events.' }));
  }
}
