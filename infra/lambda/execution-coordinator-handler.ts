import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { coordinatorRuntime } from '../lib/coordinator-runtime.js';
import { processCoordinatorDeliveries } from '../lib/coordinator-delivery.js';
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const runtime = coordinatorRuntime();
  try {
    return await processCoordinatorDeliveries(event,
      (message, now) => runtime.coordinator.capture(message, now),
      () => Math.floor(Date.now() / 1000), line => console.log(line));
  } finally { runtime.close(); }
}
