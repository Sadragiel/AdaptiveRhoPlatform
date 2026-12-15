import { DeliverySnapshotAws } from './delivery-snapshot.js';
import { DeliveryInvocationIntent } from './delivery-intent.js';
import { DeliveryHelperApproval, invokeApprovedDeliveryHelper, readDeliveryLogEvidence, DeliveryCliRunner } from './delivery-cli.js';
import { DeliveryResultScope, verifyDeliveryResults } from './delivery-results.js';
import { ArtifactReference } from '../../lib/cloud-worker-transports.js';
import { WorkIdentity } from '../../lib/cloud-worker-contract.js';
import { monitorDelivery, DeliverySnapshot } from './delivery-monitor.js';
import { probePlanHash } from '../../lib/delivery-probe.js';
import assert from 'node:assert/strict';
export interface DeliverySessionPorts {
  snapshot: Pick<DeliverySnapshotAws, 'read' | 'scope'>;
  intent: DeliveryInvocationIntent;
  readArtifact(work: WorkIdentity, ref: ArtifactReference): Promise<Uint8Array>;
  cli: DeliveryCliRunner;
  cleanup(): Promise<void>;
  sleep(): Promise<void>;
  report(snapshot: DeliverySnapshot): void;
}
/** Composes the tested adapters. Does not submit an experiment. Resume is strictly
 * read-only, including no cleanup. Errors escape without retrying mutations.
 */
export async function monitorDeliverySession(ports: DeliverySessionPorts, resultScope: DeliveryResultScope,
  clock: () => number, options: { resume: boolean; cleanupApproved: boolean; helperApproval?: DeliveryHelperApproval }) {
  const scope = ports.snapshot.scope, plan = scope.plan, hash = probePlanHash(plan);
  assert.equal(resultScope.work.experimentId, plan.experimentId);
  assert.equal(resultScope.work.configurationHash, plan.configurationHash);
  assert.equal(resultScope.imageDigest, plan.imageDigest);
  if (options.resume) assert.equal(options.cleanupApproved, false, 'resume must be read-only');
  else { assert.equal(options.helperApproval?.planHash, hash); assert.equal(options.helperApproval.accountId, scope.accountId); }
  let verifiedOutput: string | undefined;
  return monitorDelivery({
    async snapshot() {
      const raw = await ports.snapshot.read();
      let artifactVerified = false;
      if (raw.workflow.status === 'SUCCEEDED') {
        assert.equal(typeof raw.workflow.output, 'string');
        if (verifiedOutput !== raw.workflow.output) {
          await verifyDeliveryResults(resultScope, raw.workflow.output, ports.readArtifact);
          verifiedOutput = raw.workflow.output;
        }
        artifactVerified = true;
      }
      // Window is fixed to this execution, capped to the log reader's20min bound.
      const start = raw.state.admission.deadline - 900, end = Math.min(clock(), raw.state.admission.deadline + 180);
      assert.ok(start >= 0 && end > start);
      const observedHashes = raw.receipts.length ? await readDeliveryLogEvidence(start*1000, end*1000, ports.cli) : [];
      const s: DeliverySnapshot = { status: raw.workflow.status, deadline: raw.state.admission.deadline,
        starts: raw.state.starts, active: raw.state.active, globalActive: raw.globalActive,
        allTasksStopped: raw.allTasksStopped, artifactVerified, reservationUnchanged: true,
        probePlanHash: raw.probePlanHash, receipts: raw.receipts, observedHashes,
        invocationIntentExists: await ports.intent.exists() };
      ports.report(s); return s;
    },
    async invoke() {
      assert.equal(options.resume, false);
      const outcome = await invokeApprovedDeliveryHelper(plan, ports.intent, options.helperApproval!, clock, ports.cli);
      if (outcome !== 'sent') throw new Error('Helper outcome uncertain; preserve intent and resume read-only');
    },
    async cleanup() { assert.equal(options.resume, false); assert.equal(options.cleanupApproved, true); await ports.cleanup(); },
    sleep: ports.sleep
  }, clock, { expectedPlanHash: hash, resume: options.resume, cleanupApproved: options.cleanupApproved });
}
