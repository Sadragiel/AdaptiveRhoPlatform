import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { EpochReservation } from './epoch-reservation.js';
import { EpochTransition } from './epoch-transition.js';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { EpochResultStore } from './epoch-result-store.js';
import { contentHash } from './cloud-worker-contract.js';
import { epochWorkPlanHash, serializeEpochWorkPlan } from './epoch-work-plan.js';

/** Trusted host preparation, not ECS dispatch or a reusable launch authorization.
 * Code/DLL must come from reviewed runtime configuration, never a worker reply. */
export class EpochLaunchPreparation {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string) {}
  async prepare(campaign: string, partition: number, token: string, input: Uint8Array,
    runtime: { codeRevision: string; workerDllSha256: string }, now: number) {
    if (input.byteLength > 12 * 1024 * 1024 || !Number.isSafeInteger(now) || now < 0) throw new Error('invalid preparation input');
    const bytes = Buffer.from(input), codeRevision = runtime.codeRevision, workerDllSha256 = runtime.workerDllSha256;
    const slot = await new EpochReservation(this.doc, this.table).inspect(campaign, partition);
    const { target } = await new EpochTransition(this.doc, this.table).inspect(campaign);
    const binding = await new EpochPlanRegistry(this.doc, this.table).inspect(campaign);
    if (slot.token !== token || slot.status !== 'RESERVED' || slot.task_arn !== undefined
      || slot.wire_plan_hash !== epochWorkPlanHash(target) || !Number.isSafeInteger(slot.reserved_at)
      || now < slot.reserved_at || now - slot.reserved_at > 60) throw new Error('reservation not ready for preparation');
    const root = (await this.doc.send(new GetCommand({ TableName: this.table,
      Key: { pk: `ADMISSION#${binding.rootAdmissionId}`, sk: 'STATE' }, ConsistentRead: true }))).Item;
    if (!root || root.cancelled !== false || root.envelope_hash !== binding.prepared.envelope_hash
      || root.reserved_micro_usd !== binding.prepared.reserved_micro_usd) throw new Error('root preparation refused');
    const expected = { canonicalPlan: serializeEpochWorkPlan(target), wireHash: epochWorkPlanHash(target),
      rootAdmissionId: binding.rootAdmissionId, launchToken: token, partitionIndex: partition, codeRevision,
      workerDllSha256, imageDigest: root.admission?.envelope?.imageDigest, inputSha256: contentHash(bytes) };
    // Rechecks root/slot/assignment at commit, not merely at the reads above.
    await new EpochResultStore(this.doc, this.table).prepare(expected, bytes, now);
    return Object.freeze(expected);
  }
}
