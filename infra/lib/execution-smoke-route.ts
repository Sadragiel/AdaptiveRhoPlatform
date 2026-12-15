/** Dedicated bounded acceptance queue, never the Step13 research queue. */
export const EXECUTION_SMOKE_QUEUE = 'adaptive-rho-dev-execution-smoke';
export function executionSmokeQueueUrl(account: string): string {
  if (!/^[0-9]{12}$/.test(account)) throw new Error('invalid queue account');
  return `https://sqs.us-east-1.amazonaws.com/${account}/${EXECUTION_SMOKE_QUEUE}`;
}
export function isExecutionSmokeQueueUrl(value: string): boolean {
  return /^https:\/\/sqs\.us-east-1\.amazonaws\.com\/[0-9]{12}\/adaptive-rho-dev-execution-smoke$/.test(value);
}
