import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { EpochTransition } from './epoch-transition.js';
import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { EpochResultPublisher } from './epoch-result-publisher.js';
import { inspectEpochWorkflowBinding } from './epoch-workflow-binding.js';
import { inspectEpochCompletion } from './epoch-completion.js';
import { contentHash } from './cloud-worker-contract.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** Read-only candidate, never a completion claim or callback authorization. */
export async function inspectEpochCompletionCandidate(doc: DynamoDBDocumentClient, table: string,
  registry: Pick<EpochPlanRegistry, 'inspect'>, transition: Pick<EpochTransition, 'inspect'>,
  store: EpochResultStore, inputs: EpochInputArtifacts, publisher: EpochResultPublisher,
  canonicalPlan: string, wire: string, now: () => number) {
  const plan = parseEpochWorkPlan(canonicalPlan, wire);
  const beforeTime = now();
  const before = await inspectEpochWorkflowBinding(doc, table, registry, transition, canonicalPlan, wire, beforeTime);
  const completion = await inspectEpochCompletion(doc, table, store, inputs, publisher, before.root, canonicalPlan, wire);
  const afterTime = now();
  if (afterTime < beforeTime) throw new Error('completion clock moved backwards');
  const after = await inspectEpochWorkflowBinding(doc, table, registry, transition, canonicalPlan, wire, afterTime);
  const finished = now();
  if (!Number.isSafeInteger(finished) || finished < afterTime || finished >= plan.deadline_unix_seconds)
    throw new Error('completion inspection time invalid or expired');
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('workflow binding changed during completion');
  const evidence = JSON.parse(completion.canonical);
  if (contentHash(Buffer.from(completion.canonical)) !== completion.sha256 || evidence.root !== before.root
    || evidence.wire !== before.wire || evidence.experiment !== before.experiment)
    throw new Error('completion evidence scope mismatch');
  if (evidence.allReservationsStopped !== true) throw new Error('completion resources not drained');
  const canonical = JSON.stringify({ schema_version: '14B.completion-candidate.1', binding: after,
    completion: evidence, completionSha256: completion.sha256 });
  return Object.freeze({ canonical, sha256: contentHash(Buffer.from(canonical)) });
}
