import { coordinatorRuntime } from '../lib/coordinator-runtime.js';

/** Independent from the stop-only watchdog: orchestration failure cannot skip stops. */
export async function handler() {
  const runtime = coordinatorRuntime();
  let failures = 0;
  try {
    for (const state of await runtime.ledger.activeAdmissions(true)) {
      try { await runtime.coordinator.tick(state.admission.work.experimentId, Math.floor(Date.now() / 1000)); }
      catch { failures++; }
    }
    // Never expose task tokens or SDK response bodies through Lambda logs.
    if (failures) throw new Error(`execution reconciliation failures: ${failures}`);
  } finally { runtime.close(); }
}
