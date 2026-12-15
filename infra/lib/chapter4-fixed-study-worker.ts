import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { StageHandler } from './cloud-worker-runner.js';
import { parseFixedStudyInput, readFixedStudyShard } from './chapter4-fixed-study.js';
import { BoundedProcessError } from './worker-failure.js';

const exec = promisify(execFile);

export function fixedStudyWorker(partition: number, deadlineSeconds: number, phase = 0): StageHandler {
  return async (bytes, work, signal) => {
    const input = parseFixedStudyInput(bytes, work);
    const remaining = deadlineSeconds * 1000 - Date.now() - 8_000;
    if (partition < 0 || partition >= input.workers || !Number.isInteger(partition)
      || !Number.isSafeInteger(deadlineSeconds) || remaining < 1_000) throw Error('Fixed study worker bound invalid');
    signal.throwIfAborted();
    const child = exec('/usr/local/bin/python', ['/app/calibration/chapter4_fixed_study.py', '-', String(phase), String(partition)], {
      cwd: '/app/calibration',
      env: { PYTHONPATH: '/app/calibration:/app/python', PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', HOME: '/tmp' },
      timeout: Math.min(90_000, remaining), maxBuffer: 128 * 1024, killSignal: 'SIGKILL', signal, encoding: 'buffer',
    });
    child.child.stdin?.on('error', () => child.child.kill('SIGKILL'));
    child.child.stdin?.end(bytes);
    const { stdout } = await child.catch((cause: { code?: unknown; killed?: boolean; signal?: string }) => {
      if (signal.aborted) throw new BoundedProcessError('cancelled');
      if (cause.killed) throw new BoundedProcessError('timeout', undefined, cause.signal);
      if (cause.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new BoundedProcessError('output-limit');
      if (typeof cause.code === 'number') throw new BoundedProcessError('exit', cause.code, cause.signal);
      throw new BoundedProcessError('spawn');
    });
    signal.throwIfAborted();
    readFixedStudyShard(stdout, work, bytes, partition, phase);
    return stdout;
  };
}
