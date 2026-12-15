import { setTimeout as delay } from 'node:timers/promises';

/** Bounded read-only polling, never retries mutations or releases capacity. */
export async function withEpochWorkerMonitor<T>(check: () => Promise<void>, parent: AbortSignal,
  execute: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stopped = new AbortController(), signal = AbortSignal.any([parent, stopped.signal]);
  const boundedCheck = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([check(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('worker state check timed out')), 5000);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  };
  parent.throwIfAborted(); await boundedCheck(); parent.throwIfAborted();
  let finished = false;
  const monitoring = (async () => {
    try {
      while (!signal.aborted) { await delay(1000, undefined, { signal }); await boundedCheck(); }
    } catch {
      if (!finished) stopped.abort(new Error('worker state check failed'));
    }
  })();
  try {
    const result = await execute(signal);
    signal.throwIfAborted(); await boundedCheck(); signal.throwIfAborted();
    return result;
  } finally {
    finished = true; stopped.abort(); await monitoring;
  }
}
