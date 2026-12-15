import { TransactGetCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { ArtifactTransport } from './cloud-worker-transports.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { inspectEpochCompletionCandidate } from './epoch-completion-candidate.js';
import { commitEpochCompletionDecision, inspectEpochCompletionDecision } from './epoch-completion-decision.js';
import { publishEpochCompletionArtifact, reconcileEpochCompletionArtifact } from './epoch-completion-artifact.js';
import { sendEpochCompletionCallback } from './epoch-callback-send.js';
import { reconcileEpochCallback } from './epoch-callback-reconcile.js';

/** Resumable completion-only coordinator. Call once result/resource prerequisites
 * hold. No launches, retries, heartbeat loop or exception-to-success conversion. */
export async function advanceEpochCompletion(sfn: SFNClient, artifacts: Pick<ArtifactTransport, 'get' | 'put'>,
  ...args: Parameters<typeof inspectEpochCompletionCandidate>) {
  const [doc, table, registry, , , , , canonicalPlan, wire] = args;
  const plan = parseEpochWorkPlan(canonicalPlan, wire);
  const binding = await registry.inspect(plan.campaign_id), root = binding.rootAdmissionId;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || !/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid completion coordinator scope');
  const stages = ['EPOCH_COMPLETION', 'EPOCH_COMPLETION_ARTIFACT', 'EPOCH_CALLBACK_SEND', 'EPOCH_CALLBACK_ACK'];
  const snapshot = await doc.send(new TransactGetCommand({ TransactItems: stages.map(sk =>
    ({ Get: { TableName: table, Key: { pk: 'ADMISSION#' + root, sk } } })) }));
  if (snapshot.Responses?.length !== stages.length) throw new Error('incomplete completion stage snapshot');
  const [decision, artifact, send, ack] = snapshot.Responses.map(r => r.Item);
  if ((!decision && (artifact || send || ack)) || (!artifact && (send || ack)) || (!send && ack))
    throw new Error('completion stages inconsistent');
  if (decision) {
    const existing = await inspectEpochCompletionDecision(doc, table, root), b = JSON.parse(existing.canonical).binding;
    if (b.wire !== wire || b.campaign !== plan.campaign_id || b.epoch !== plan.epoch_id || b.experiment !== plan.experiment_id)
      throw new Error('completion coordinator decision scope mismatch');
  }
  // Presence of SEND always selects reconciliation, even if ACK is absent.
  // A crash before the actual send cannot be distinguished from a lost reply.
  if (send) {
    const proof = await reconcileEpochCallback(doc, table, root, artifacts, sfn);
    return Object.freeze({ status: 'DELIVERED' as const, recovered: true, decisionSha256: proof.decisionSha256 });
  }
  if (!decision) await commitEpochCompletionDecision(...args);
  if (!artifact) await publishEpochCompletionArtifact(artifacts, ...args);
  else await reconcileEpochCompletionArtifact(doc, table, root, artifacts);
  const result = await sendEpochCompletionCallback(sfn, artifacts, ...args);
  return Object.freeze({ status: 'DELIVERED' as const, recovered: false, decisionSha256: result.decisionSha256 });
}
