import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';
import { DeliveryInvocationIntent } from './delivery-intent.js';

export interface HelperInvokeRequest {
  functionName: 'adaptive-rho-dev-delivery-probe'; region: 'us-east-1';
  invocationType: 'RequestResponse'; logType: 'None'; payload: string;
}
export interface HelperInvokeResponse { statusCode: number; functionError?: string; payload: string }
/** Transport injected; no client construction on import and no retry. The caller
 * must check deployed helper hash/plan and secure explicit invocation approval.
 */
export async function invokeDeliveryOnce(plan: DeliveryProbePlan, intent: DeliveryInvocationIntent,
  invoke: (r: HelperInvokeRequest) => Promise<HelperInvokeResponse>, now: () => number,
  approvedPlanHash: string): Promise<'sent' | 'inconclusive'> {
  const hash = probePlanHash(plan);
  if (approvedPlanHash !== hash || now() >= plan.expiresAt || plan.expiresAt - now() > 3600)
    throw new Error('invocation not approved or expired');
  await intent.claim(now());
  // A slow disk write must not turn into a late invocation.
  if (now() >= plan.expiresAt) throw new Error('invocation expired after intent');
  const response = await invoke({ functionName: 'adaptive-rho-dev-delivery-probe', region: 'us-east-1',
    invocationType: 'RequestResponse', logType: 'None', payload: JSON.stringify({ planHash: hash }) });
  if (response.statusCode !== 200 || response.functionError || Buffer.byteLength(response.payload) > 1024)
    return 'inconclusive';
  let row: any; try { row = JSON.parse(response.payload); } catch { return 'inconclusive'; }
  if (!row || Object.keys(row).sort().join(',') !== 'acknowledged,status') return 'inconclusive';
  return row.status === 'sent' && row.acknowledged === 3 ? 'sent' : 'inconclusive';
}
