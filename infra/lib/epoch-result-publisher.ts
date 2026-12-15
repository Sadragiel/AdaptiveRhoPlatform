import { ArtifactTransport } from './cloud-worker-transports.js';
import { EpochResultStore } from './epoch-result-store.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Persist bytes before acceptance. Never acknowledges a lease, callback or ECS task.
 * Failures propagate, including uncertain writes; reconcile is strictly read-only. */
export class EpochResultPublisher {
  constructor(private readonly store: EpochResultStore, private readonly artifacts: ArtifactTransport,
    private readonly now: () => number) {}

  async publish(root: string, token: string, input: Uint8Array, output: Uint8Array) {
    if (input.byteLength > 12 * 1024 * 1024 || output.byteLength > 5 * 1024 * 1024) throw new Error('result artifacts exceed bounds');
    const inputCopy = Buffer.from(input), outputCopy = Buffer.from(output);
    const { work } = await this.store.verify(root, token, inputCopy, outputCopy);
    const ref = await this.artifacts.put(work, outputCopy);
    // Verify the exact stored version, not a latest-object lookup or upload receipt alone.
    const persisted = await this.artifacts.get(work, ref);
    await this.store.record(root, token, inputCopy, persisted, ref, this.now());
    return ref;
  }

  async reconcile(root: string, token: string, input: Uint8Array) {
    if (input.byteLength > 12 * 1024 * 1024) throw new Error('input artifact exceeds bounds');
    const inputCopy = Buffer.from(input);
    const row = await this.store.inspect(root, token);
    // Get identity from pinned expectation, never from untrusted output metadata.
    const e = await this.store.inspectionExpectation(root, token);
    const p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    const work = { experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' as const };
    const bytes = await this.artifacts.get(work, row.artifact);
    const { verified } = await this.store.verify(root, token, inputCopy, bytes);
    // DynamoDB attribute ordering is not significant.
    if (Object.keys(row.verified).length !== Object.keys(verified).length
      || Object.entries(verified).some(([k, v]) => row.verified[k] !== v)) throw new Error('accepted verification metadata mismatch');
    return { artifact: row.artifact, verified };
  }
}
