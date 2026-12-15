import { ArtifactTransport } from './cloud-worker-transports.js';
import { EpochResultStore } from './epoch-result-store.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Immutable input pinning after preparation, before dispatch. No launch authority. */
export class EpochInputArtifacts {
  constructor(private readonly store: EpochResultStore, private readonly artifacts: ArtifactTransport,
    private readonly now: () => number) {}
  async publish(root: string, token: string, input: Uint8Array) {
    if (input.byteLength > 12 * 1024 * 1024) throw new Error('input exceeds bounds');
    const bytes = Buffer.from(input), work = await this.store.verifyInput(root, token, bytes);
    const ref = await this.artifacts.put(work, bytes);
    const stored = await this.artifacts.get(work, ref);
    await this.store.pinInput(root, token, stored, ref, this.now());
    return ref;
  }
  async load(root: string, token: string) {
    const e = await this.store.inspectionExpectation(root, token), p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
    const ref = await this.store.inspectInput(root, token);
    const bytes = await this.artifacts.get({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' }, ref);
    await this.store.verifyInput(root, token, bytes);
    return { ref, bytes };
  }
}
