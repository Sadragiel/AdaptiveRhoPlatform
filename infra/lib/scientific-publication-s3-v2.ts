import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from './cloud-worker-contract.js';
import { parseScientificBoundWorkV2 as parseScientificWorkV2, ScientificStageV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';

/** Host pins bucket/client. No latest-version fallback, mutation retries, delete,
 * callback or account provisioning. This adapter is not a launch permission. */
export class ScientificPublicationS3V2 {
  private readonly prefix: string;
  constructor(private readonly client: S3Client, private readonly bucket: string, body: string, stage: ScientificStageV2,
    private readonly pilotShardObjects?: 0 | 1 | 'collector') {
    const work = parseScientificWorkV2(body, stage);
    this.prefix = scientificWorkKeyV2(work.experiment_id, work.configuration_hash, stage);
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('invalid publication bucket');
    if (pilotShardObjects !== undefined && (stage !== 'execution' || ![0, 1, 'collector'].includes(pilotShardObjects)))
      throw new Error('invalid pilot object access');
  }
  private limit(key: string, writing = false) {
    if (key === `${this.prefix}/manifest.json`) return 262144;
    if (key.startsWith(`${this.prefix}/objects/`)) {
      const suffix=key.slice(this.prefix.length + 9);
      if (/^[a-f0-9]{64}$/.test(suffix)) return 100000000;
      const shard=/^shard-([01])\/[a-f0-9]{64}$/.exec(suffix);
      if (shard && (this.pilotShardObjects === Number(shard[1]) || (this.pilotShardObjects === 'collector' && !writing)))
        return 100000000;
    }
    throw new Error('publication key outside stage');
  }
  private version(version: unknown): asserts version is string {
    if (typeof version !== 'string' || !version.length || version === 'null' || version.length > 1024
      || /[\x00-\x1f\x7f]/.test(version)) throw new Error('immutable version required');
  }
  async putIfAbsent(key: string, input: Uint8Array, signal: AbortSignal) {
    signal.throwIfAborted(); const limit = this.limit(key, true);
    if (input.byteLength > limit) throw new Error('publication too large');
    if (await this.client.config.maxAttempts() !== 1 || await this.client.config.region() !== 'us-east-1')
      throw new Error('publication requires one attempt in approved region');
    const bytes = Buffer.from(input), hash = contentHash(bytes);
    if (key !== `${this.prefix}/manifest.json` && !key.endsWith('/' + hash.slice(7))) throw new Error('object key hash mismatch');
    const result = await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes,
      IfNoneMatch: '*', ServerSideEncryption: 'AES256', ContentType: 'application/octet-stream',
      ChecksumSHA256: Buffer.from(hash.slice(7), 'hex').toString('base64') }), { abortSignal: signal });
    this.version(result.VersionId); return result.VersionId;
  }
  async read(key: string, version: string, signal: AbortSignal): Promise<Uint8Array> {
    signal.throwIfAborted(); const limit = this.limit(key); this.version(version);
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, VersionId: version }), { abortSignal: signal });
    if (result.VersionId !== version || !result.Body || (result.ContentLength !== undefined
      && (!Number.isSafeInteger(result.ContentLength) || result.ContentLength < 0 || result.ContentLength > limit)))
      throw new Error('invalid publication response');
    let total = 0; const chunks: Buffer[] = [];
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array) || (total += chunk.byteLength) > limit) throw new Error('publication stream exceeds bound');
      chunks.push(Buffer.from(chunk));
    }
    signal.throwIfAborted();
    if (result.ContentLength !== undefined && result.ContentLength !== total) throw new Error('truncated publication stream');
    return Buffer.concat(chunks);
  }
}
