import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { contentHash, parseWorkMessage, WorkMessage } from './cloud-worker-contract.js';

/** Token-free delivery receipt. Never log body, parser output, or SDK errors. */
export async function processCoordinatorDeliveries(event: SQSEvent,
  capture: (message: WorkMessage, now: number) => Promise<unknown>,
  now: () => number, emit: (line: string) => void): Promise<SQSBatchResponse> {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    let outcome = 'retry';
    try {
      const result = await capture(parseWorkMessage(record.body, 'execution'), now());
      outcome = ['pending', 'complete', 'failed', 'absent'].includes(String(result)) ? String(result) : 'processed';
    } catch { batchItemFailures.push({ itemIdentifier: record.messageId }); }
    const rawCount = record.attributes?.ApproximateReceiveCount;
    const count = typeof rawCount === 'string' && /^[1-9][0-9]{0,5}$/.test(rawCount) ? Number(rawCount) : null;
    try { emit(JSON.stringify({ event: 'coordinator_delivery', schema_version: '1.0.0',
      message_id_sha256: contentHash(Buffer.from(record.messageId)), receive_count: count, outcome })); }
    catch { /* Observability failure must not turn accepted work into a retry. */ }
  }
  return { batchItemFailures };
}
