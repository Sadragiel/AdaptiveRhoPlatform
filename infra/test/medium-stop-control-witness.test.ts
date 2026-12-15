import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMediumStopControlWitness, mediumInput, mediumPartitionResult, readMediumPartitionResult } from '../lib/medium-calibration-route.js';
import { awaitMediumStopControl, mediumCalibrationWorker } from '../lib/medium-calibration-worker.js';

const image = 'sha256:' + 'a'.repeat(64);
const retryId = 'v2-medium-a-20261201000002-stop-control';
const witnessId = 'v2-medium-a-20261201000003-stop-control';
process.env.MEDIUM_STOP_CONTROL_RETRY = retryId;
process.env.MEDIUM_STOP_CONTROL_WITNESS = witnessId;
const { work, input } = mediumInput(witnessId, image);

test('two control workers emit distinct independently pinned group witnesses without starting Python', async () => {
  for (const partition of [0, 1]) {
    const worker = mediumCalibrationWorker(partition, image, Math.floor(Date.now() / 1000) + 10);
    const bytes = await worker(input, work, new AbortController().signal);
    const row = readMediumPartitionResult(bytes, work, image, partition);
    assert.equal(row.status, 'control_ready');
    assert.equal(row.fixed_transitions, 0);
    assert.equal(row.search_transitions, 0);
    assert.equal(row.metrics, null);
    assert.throws(() => readMediumPartitionResult(bytes, work, image, 1 - partition), /identity mismatch/);
  }
});

test('a changed point, mismatched input, old identity, and pre-cancellation fail closed', async () => {
  const raw = JSON.parse(makeMediumStopControlWitness(work, 0).toString());
  raw.point[0] = '0';
  assert.throws(() => mediumPartitionResult(input, work, image, 0, Buffer.from(JSON.stringify(raw))), /point mismatch/);
  assert.throws(() => makeMediumStopControlWitness({ ...work, experimentId: retryId }, 0), /unreviewed/);
  const worker = mediumCalibrationWorker(0, image, Math.floor(Date.now() / 1000) + 10);
  await assert.rejects(worker(Buffer.from('{}'), work, new AbortController().signal), /input mismatch/);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(worker(input, work, cancel.signal), /abort/i);
});

test('fast startup permits the witness fallback horizon without extending the historical control', async () => {
  const deadline = Math.floor(Date.now() / 1000) + 75;
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(awaitMediumStopControl(deadline, cancel.signal, retryId), /lifetime/);
  await awaitMediumStopControl(deadline, cancel.signal, witnessId);
});
