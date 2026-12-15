import { contentHash, parseWorkMessage, validateIdentity } from './cloud-worker-contract.js';

/** Deployment-pinned plan, never taken from invocation payload. */
export interface DeliveryProbePlan {
  version: '14B.delivery.1'; experimentId: string; configurationHash: string;
  imageDigest: string; expiresAt: number;
}
export function validateProbePlan(plan: DeliveryProbePlan): void {
  if (!plan || Object.keys(plan).sort().join(',') !== 'configurationHash,experimentId,expiresAt,imageDigest,version'
    || plan.version !== '14B.delivery.1' || !/^step14b-delivery-[0-9]{8}-[a-z0-9]{8}$/.test(plan.experimentId)
    || !/^sha256:[a-f0-9]{64}$/.test(plan.imageDigest)
    || !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt < 1) throw new Error('invalid probe plan');
  validateIdentity({ ...plan, taskClass: 'execution' });
}
export function probePlanHash(plan: DeliveryProbePlan): string {
  validateProbePlan(plan);
  return contentHash(Buffer.from(JSON.stringify([plan.version, plan.experimentId,
    plan.configurationHash, plan.imageDigest, plan.expiresAt, [0, 20, 60]])));
}
export interface ProbePorts {
  snapshot(): Promise<{ callback: any; admission: any; metadata: any }>;
  // Conditional durable claim; any failure prevents ALL sends. Never erase it.
  claim(hash: string): Promise<void>;
  send(body: string, delaySeconds: number): Promise<string>;
  receipt(index: number, messageId: string): Promise<void>;
  now(): number;
}
export type ProbeResult = { status: 'sent' | 'refused' | 'inconclusive'; acknowledged: number };
export async function runDeliveryProbe(plan: DeliveryProbePlan, event: unknown, ports: ProbePorts): Promise<ProbeResult> {
  let claimed = false, acknowledged = 0;
  try {
    const hash = probePlanHash(plan), input = event as Record<string, unknown>;
    const now = ports.now();
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).join(',') !== 'planHash' || input.planHash !== hash
      || !Number.isSafeInteger(now) || now < 0 || now >= plan.expiresAt
      || plan.expiresAt - now > 3600) return { status: 'refused', acknowledged };
    const { callback, admission, metadata } = await ports.snapshot();
    const a = admission?.admission, e = a?.envelope;
    if (callback?.configuration_hash !== plan.configurationHash || callback.failed === true
      || admission?.kind !== 'ADMISSION' || admission.cancelled !== false
      || a?.work?.experimentId !== plan.experimentId || a.work.taskClass !== 'execution'
      || a.work.configurationHash !== plan.configurationHash || !Number.isSafeInteger(a.deadline)
      || a.deadline < now + 90 || a.deadline > plan.expiresAt
      || e?.imageDigest !== plan.imageDigest || e.environment !== 'dev' || e.region !== 'us-east-1'
      || e.maxTaskStarts !== 2 || e.maxConcurrentTasks !== 2 || e.vcpu !== 1 || e.memoryGiB !== 2
      || !Number.isSafeInteger(admission.starts) || admission.starts < 1 || admission.starts > 2
      || metadata?.configuration_hash !== plan.configurationHash
      || metadata.status !== 'EXECUTION_QUEUED') return { status: 'refused', acknowledged };
    const body = JSON.stringify({ schema_version: '1.0.0', task_class: 'execution',
      experiment_id: plan.experimentId, task_token: callback.task_token,
      input: { experiment_id: plan.experimentId, configuration_hash: plan.configurationHash } });
    parseWorkMessage(body, 'execution');
    // Mark uncertain BEFORE awaiting claim: a response can be lost after commit.
    claimed = true;
    await ports.claim(hash);
    for (const [index, delay] of [0, 20, 60].entries()) {
      if (ports.now() >= Math.min(plan.expiresAt, a.deadline - delay - 20))
        return { status: 'inconclusive', acknowledged };
      const messageId = await ports.send(body, delay);
      if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(messageId))
        return { status: 'inconclusive', acknowledged };
      acknowledged++;
      await ports.receipt(index, messageId);
    }
    return { status: 'sent', acknowledged };
  } catch {
    // Raw SDK errors may carry token-bearing request data. Never return/log them.
    return { status: claimed ? 'inconclusive' : 'refused', acknowledged };
  }
}
