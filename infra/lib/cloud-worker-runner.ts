import { Lease, LeaseTransport } from './cloud-worker-leases.js';
import { WorkIdentity, TaskClass, validateIdentity } from './cloud-worker-contract.js';
import { ArtifactReference, ArtifactTransport, CallbackTransport, Delivery, QueueTransport } from './cloud-worker-transports.js';
import { safeFailureDetails } from './worker-failure.js';

export type StageHandler = (input: Uint8Array, work: WorkIdentity, signal: AbortSignal) => Promise<Uint8Array>;
export interface WorkerPorts {
  leases: Pick<LeaseTransport, 'inspect' | 'claim' | 'heartbeat' | 'complete'>;
  artifacts: Pick<ArtifactTransport, 'get' | 'put'>;
  callbacks: Pick<CallbackTransport, 'heartbeat' | 'complete'>;
  queue: Pick<QueueTransport, 'heartbeat' | 'acknowledge'>;
  // Trusted immutable registry, NEVER an S3 URI/command taken from message.input.
  resolveInput(work: WorkIdentity): Promise<ArtifactReference>;
  handlers: Partial<Record<TaskClass, StageHandler>>;
  // Trusted composition only; never selected from queue payload or input data.
  beforeExecute?(work: WorkIdentity, lease: Readonly<Lease>, signal: AbortSignal, input?: Uint8Array): Promise<void>;
}
export interface WorkerRunOptions {
  owner: string; maximumAttempts: number; timeoutMilliseconds: number;
  heartbeatMilliseconds: number; signal?: AbortSignal; now?: () => number;
}
export class WorkerRunError extends Error {
  readonly details: ReturnType<typeof safeFailureDetails>;
  constructor(public readonly stage: string, failure?: unknown) {
    super(`Worker processing failed at ${stage}; delivery retained for reconciliation`);
    this.details = safeFailureDetails(failure);
  }
}
export function workerFailureRecord(error: unknown) {
  const stages = ['options', 'unsupported-stage', 'inspect', 'claim', 'claim-reconciliation',
    'initial-heartbeat', 'input', 'before-execute', 'execute', 'artifact', 'final-heartbeat', 'durable-completion',
    'callback', 'acknowledge', 'replay-integrity', 'cancelled'];
  return { event: 'bounded_worker_failed', stage: error instanceof WorkerRunError && stages.includes(error.stage)
    ? error.stage : 'startup', ...(error instanceof WorkerRunError ? error.details : safeFailureDetails(error)) };
}

/** One delivery only. No SDK clients, polling service or arbitrary process dispatch.
 * Production handlers must kill child processes when signalled. SDK request
 * timeouts and the independent external watchdog are still mandatory.
 */
export async function processDelivery(delivery: Delivery, ports: WorkerPorts, options: WorkerRunOptions): Promise<'completed' | 'replayed'> {
  validateIdentity(delivery.message);
  if (!/^[a-f0-9-]{36}$/.test(options.owner) || !Number.isSafeInteger(options.maximumAttempts)
    || options.maximumAttempts < 1 || options.maximumAttempts > 3
    || !Number.isSafeInteger(options.timeoutMilliseconds) || options.timeoutMilliseconds < 1 || options.timeoutMilliseconds > 600000
    || !Number.isSafeInteger(options.heartbeatMilliseconds) || options.heartbeatMilliseconds < 1 || options.heartbeatMilliseconds > 20000)
    throw new WorkerRunError('options');
  const handler = ports.handlers[delivery.message.taskClass];
  if (!handler) throw new WorkerRunError('unsupported-stage');
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const cancellation = new AbortController();
  const onAbort = () => cancellation.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) cancellation.abort();
  const deadline = setTimeout(onAbort, options.timeoutMilliseconds);
  let stage = 'inspect', timer: ReturnType<typeof setInterval> | undefined;
  let heartbeat = Promise.resolve(), heartbeatBusy = false;
  const check = () => { if (cancellation.signal.aborted) throw new WorkerRunError('cancelled'); };
  const stopHeartbeats = async () => { if (timer) clearInterval(timer); await heartbeat; };
  const notify = async (reference: ArtifactReference) => {
    check(); stage = 'callback'; await ports.callbacks.complete(delivery.message, reference);
    check(); stage = 'acknowledge'; await ports.queue.acknowledge(delivery);
  };
  try {
    check();
    const existing = await ports.leases.inspect(delivery.message);
    if (existing?.status === 'COMPLETE') {
      stage = 'replay-integrity';
      await ports.artifacts.get(delivery.message, existing.result as ArtifactReference);
      await notify(existing.result as ArtifactReference);
      return 'replayed';
    }
    stage = 'claim';
    let lease: Lease;
    try { lease = await ports.leases.claim(delivery.message, options.owner, now(), options.maximumAttempts); }
    catch {
      // A transaction may have committed before its response was lost.
      const observed = await ports.leases.inspect(delivery.message);
      if (!observed || observed.status !== 'RUNNING' || observed.owner !== options.owner
        || !Number.isSafeInteger(observed.fence) || observed.fence < 1 || observed.lease_expires <= now())
        throw new WorkerRunError('claim-reconciliation');
      lease = { owner: options.owner, fence: observed.fence };
    }
    const pulse = async () => {
      check(); await ports.leases.heartbeat(delivery.message, lease, now());
      check(); await ports.queue.heartbeat(delivery);
      check(); await ports.callbacks.heartbeat(delivery.message);
    };
    stage = 'initial-heartbeat'; await pulse();
    timer = setInterval(() => {
      if (heartbeatBusy || cancellation.signal.aborted) return;
      heartbeatBusy = true;
      heartbeat = pulse().catch(() => cancellation.abort()).finally(() => { heartbeatBusy = false; });
    }, options.heartbeatMilliseconds);
    stage = 'input';
    const inputReference = await ports.resolveInput(delivery.message);
    const input = await ports.artifacts.get(delivery.message, inputReference);
    check(); stage = 'before-execute';
    if (ports.beforeExecute) await ports.beforeExecute(delivery.message, Object.freeze({ ...lease }), cancellation.signal, input);
    check(); stage = 'execute';
    const output = await handler(input, delivery.message, cancellation.signal);
    check(); stage = 'artifact';
    const result = await ports.artifacts.put(delivery.message, output);
    await stopHeartbeats(); check();
    // Renew/check cancellation immediately before conditional completion.
    stage = 'final-heartbeat'; await pulse(); check();
    stage = 'durable-completion'; await ports.leases.complete(delivery.message, lease, now(), result);
    // A lost callback/ack can now replay the saved result without computation.
    await notify(result);
    return 'completed';
  } catch (error) {
    cancellation.abort();
    throw error instanceof WorkerRunError ? error : new WorkerRunError(stage, error);
  } finally {
    clearTimeout(deadline); if (timer) clearInterval(timer);
    options.signal?.removeEventListener('abort', onAbort);
    await heartbeat;
  }
}
