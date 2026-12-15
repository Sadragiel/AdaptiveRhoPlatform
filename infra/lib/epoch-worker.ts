import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { executionHandler, ScientificRuntime } from './scientific-worker.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { withEpochWorkerMonitor } from './epoch-worker-monitor.js';

export type EpochWorkerRuntime = Omit<ScientificRuntime, 'epoch' | 'shared'> & { endpoint: string };

/** Internal one-shot worker adapter. Publication/leases/task termination are separate.
 * taskArn must come from trusted task identity discovery, never queue payload. */
export async function executeEpochAssignment(store: EpochResultStore, inputs: EpochInputArtifacts,
  root: string, token: string, taskArn: string, runtime: EpochWorkerRuntime, signal: AbortSignal,
  now: () => number, handlerFactory = executionHandler) {
  signal.throwIfAborted();
  const r = { ...runtime };
  const e = await store.inspectionExpectation(root, token), p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
  const dispatch = await store.inspectDispatch(root, token), request = JSON.parse(dispatch.canonical);
  if (r.codeRevision !== e.codeRevision || r.workerDllSha256 !== e.workerDllSha256 || r.imageDigest !== e.imageDigest
    || request.image_digest !== e.imageDigest || request.code_revision !== e.codeRevision
    || request.worker_dll_sha256 !== e.workerDllSha256 || request.partition !== e.partitionIndex
    || request.count !== 1 || request.vcpu !== 1 || request.memory_gib !== 2
    || !Number.isSafeInteger(request.deadline) || request.deadline > p.deadline_unix_seconds
    || !Number.isSafeInteger(r.timeoutSeconds) || r.timeoutSeconds < 1 || r.timeoutSeconds > 600)
    throw new Error('worker runtime differs from pinned dispatch');
  const loaded = await inputs.load(root, token);
  if (JSON.stringify(loaded.ref) !== JSON.stringify(request.input)) throw new Error('worker input differs from dispatch');
  signal.throwIfAborted();
  const remaining = request.deadline - now();
  if (!Number.isSafeInteger(remaining) || remaining < 1) throw new Error('worker deadline elapsed');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, r.timeoutSeconds) * 1000)]);
  // Claim before process execution, never reclaim after ambiguous commit or process failure.
  await store.claimWorker(root, token, taskArn, now());
  bounded.throwIfAborted();
  const handler = handlerFactory({ dotnetPath: r.dotnetPath, workerDll: r.workerDll, workerDllSha256: r.workerDllSha256,
    codeRevision: r.codeRevision, imageDigest: r.imageDigest, workspaceRoot: r.workspaceRoot,
    timeoutSeconds: Math.min(remaining, r.timeoutSeconds), shared: { endpoint: r.endpoint, partitionIndex: e.partitionIndex as 0 | 1 },
    epoch: { canonicalPlan: e.canonicalPlan, wireHash: e.wireHash, rootAdmissionId: root, launchToken: token } });
  const bytes = await withEpochWorkerMonitor(() => store.assertWorkerCurrent(root, token, taskArn, now()), bounded,
    current => handler(loaded.bytes, { experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' }, current));
  bounded.throwIfAborted();
  await store.verify(root, token, loaded.bytes, bytes);
  return bytes;
}
