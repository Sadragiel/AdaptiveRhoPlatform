import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import type { StageHandler } from './cloud-worker-runner.js';
import { makeMediumStopControlWitness, mediumPartitionResult, mediumUnit, parseMediumInput } from './medium-calibration-route.js';
import { MEDIUM_STOP_CONTROL_DEADLINE_SECONDS, isMediumStopControlWitness } from './medium-calibration-admission.js';

const execute = promisify(execFile);
const localCohort = '/app/calibration/medium.json';
const pythonEntrypoint = '/app/calibration/run_medium_calibration.py';

export function mediumCalibrationWorker(partition: number, imageDigest: string, deadlineSeconds: number): StageHandler {
  const unit = mediumUnit(partition);
  return async (input, work, signal) => {
    parseMediumInput(input, work, imageDigest);
    signal.throwIfAborted();
    if (isMediumStopControlWitness(work.experimentId))
      return mediumPartitionResult(input, work, imageDigest, partition, makeMediumStopControlWitness(work, partition));
    const now = Math.floor(Date.now() / 1000);
    const workerDeadline = Math.min(deadlineSeconds - 5, work.experimentId.endsWith('-stop-control') ? now + 4 : deadlineSeconds);
    if (!Number.isSafeInteger(workerDeadline) || workerDeadline <= now || workerDeadline - now > 240) throw Error('invalid stage A worker deadline');
    signal.throwIfAborted();
    let stdout: Buffer;
    try {
      ({ stdout } = await execute('/usr/local/bin/python', [pythonEntrypoint, localCohort, work.experimentId, unit, String(workerDeadline)], {
        cwd: '/app/calibration', env: { PYTHONPATH: '/app/python', PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', HOME: '/tmp' },
        signal, timeout: Math.max(1, workerDeadline * 1000 - Date.now() + 1000), maxBuffer: 32768, encoding: 'buffer', killSignal: 'SIGKILL',
      }));
    } catch { throw Error('bounded stage A worker subprocess failed'); }
    signal.throwIfAborted();
    return mediumPartitionResult(input, work, imageDigest, partition, stdout);
  };
}

/** A completed stop-control worker leaves its immutable result before waiting for SIGTERM.
 * The local fallback never counts as proof that the independent ECS watchdog fired. */
export async function awaitMediumStopControl(deadlineSeconds: number, signal: AbortSignal, experimentId: string) {
  const remaining = deadlineSeconds * 1000 + 60_000 - Date.now();
  const maximum = isMediumStopControlWitness(experimentId) ? (MEDIUM_STOP_CONTROL_DEADLINE_SECONDS + 60) * 1000 : 120_000;
  if (remaining <= 0 || remaining > maximum) throw Error('invalid stage A control lifetime');
  try { await setTimeout(remaining, undefined, { signal }); }
  catch (error) {
    if (signal.aborted) return;
    throw error;
  }
  throw Error('stage A control watchdog did not stop task');
}
