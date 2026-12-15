import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { contentHash } from './cloud-worker-contract.js';
import { parseScientificBoundWorkV2, ScientificStageV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';
import { parseScientificDispatchV2, ScientificDispatchV2 } from './scientific-dispatch-v2.js';

/** Read-only: pinned settings and ancestor artifacts in this campaign/config.
 * Completion acceptance and manifest/file semantics remain the materializer's job. */
export class ScientificInputS3V2 {
  private readonly work;
  private readonly dispatch: ScientificDispatchV2;
  constructor(private readonly client: S3Client, private readonly bucket: string, body: string,
    stage: ScientificStageV2, dispatch: ScientificDispatchV2, private readonly parent: AbortSignal) {
    this.work = parseScientificBoundWorkV2(body, stage);
    this.dispatch = parseScientificDispatchV2(dispatch, this.work);
    const account = this.dispatch.cluster.split(':')[4];
    if (bucket !== `adaptive-rho-dev-artifacts-${account}-us-east-1`) throw new Error('input bucket differs from dispatch account');
  }
  async read(key: string, version: string, requested?: AbortSignal): Promise<Uint8Array> {
    const signal = requested ? AbortSignal.any([this.parent, requested]) : this.parent;
    signal.throwIfAborted();
    if (typeof version !== 'string' || !version || version === 'null' || version.length > 1024 || /[\x00-\x1f\x7f]/.test(version))
      throw new Error('immutable input version required');
    let limit = 0, expectedHash = '', exactBytes: number | undefined;
    const settings = this.dispatch.settings;
    if (key === settings.key && version === settings.version_id) {
      limit = 262144; expectedHash = settings.sha256; exactBytes = settings.bytes;
    } else for (const ref of this.work.dependencies) {
      if (key === ref.key && version === ref.version_id) { limit = 262144; expectedHash = ref.sha256; break; }
      const prefix = scientificWorkKeyV2(ref.experiment_id, ref.configuration_hash, ref.stage) + '/objects/';
      if (key.startsWith(prefix) && /^[a-f0-9]{64}$/.test(key.slice(prefix.length)) && !/[\r\n]/.test(key)) {
        limit = 100000000; expectedHash = 'sha256:' + key.slice(prefix.length); break;
      }
    }
    if (!limit) throw new Error('input outside pinned settings/ancestor scope');
    if (await this.client.config.maxAttempts() !== 1 || await this.client.config.region() !== 'us-east-1')
      throw new Error('input client must be bounded to approved region');
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, VersionId: version }), { abortSignal: signal });
    if (r.VersionId !== version || !r.Body || (r.ContentLength !== undefined &&
      (!Number.isSafeInteger(r.ContentLength) || r.ContentLength < 0 || r.ContentLength > limit))) {
      (r.Body as any)?.destroy?.(); throw new Error('invalid input response');
    }
    const chunks: Buffer[] = []; let total = 0;
    try {
      for await (const part of r.Body as AsyncIterable<Uint8Array>) {
        signal.throwIfAborted();
        if (!(part instanceof Uint8Array) || (total += part.byteLength) > limit) throw new Error('input stream exceeds bound');
        chunks.push(Buffer.from(part));
      }
      signal.throwIfAborted();
      const bytes = Buffer.concat(chunks);
      if ((r.ContentLength !== undefined && r.ContentLength !== total) || (exactBytes !== undefined && total !== exactBytes)
        || contentHash(bytes) !== expectedHash) throw new Error('input integrity mismatch');
      return bytes;
    } finally { (r.Body as any)?.destroy?.(); }
  }
}
