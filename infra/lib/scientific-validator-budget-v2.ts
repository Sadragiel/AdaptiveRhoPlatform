import { contentHash } from './cloud-worker-contract.js';
import { checkFinalizerProfileV2, type FinalizerProfileV2 } from './scientific-finalizer-profile-v2.js';

export interface ValidatorBudgetV2 {
  functionArn: string; codeHash: string; scopeHash: string;
  memoryMiB: 2048; timeoutSeconds: number; billedInitAllowanceSeconds: number;
  rateId: string; rateValidUntil: number;
  // Reviewed upper bounds rounded UP, not free-tier/discount assumptions.
  microUsdPerGiBSecond: number; microUsdPerRequest: number;
  otherOverheadMicroUsd: number;
  finalizer: FinalizerProfileV2;
}
export function allocateValidatorBudgetV2(plan: ValidatorBudgetV2, overhead: number, deadline: number) {
  const integer = (n: number, min: number, max: number) => {
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('invalid validator budget bound');
  };
  if (!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(plan.functionArn)
    || !/^sha256:[a-f0-9]{64}$/.test(plan.codeHash) || !/^sha256:[a-f0-9]{64}$/.test(plan.scopeHash)
    || plan.memoryMiB !== 2048 || !/^[A-Za-z0-9._-]{1,128}$/.test(plan.rateId))
    throw new Error('invalid pinned validator budget');
  integer(deadline, 1, Number.MAX_SAFE_INTEGER);
  integer(plan.rateValidUntil, deadline, Number.MAX_SAFE_INTEGER);
  integer(plan.timeoutSeconds, 1, 600); integer(plan.billedInitAllowanceSeconds, 1, 120);
  integer(plan.microUsdPerGiBSecond, 1, 1000000); integer(plan.microUsdPerRequest, 1, 1000000);
  integer(plan.otherOverheadMicroUsd, 1, 1000000); integer(overhead, 1, 1000000);
  const perInvocation = 2 * (plan.timeoutSeconds + plan.billedInitAllowanceSeconds) * plan.microUsdPerGiBSecond
    + plan.microUsdPerRequest;
  const timing=checkFinalizerProfileV2(plan.finalizer,plan.timeoutSeconds,plan.billedInitAllowanceSeconds);
  const finalizerPerInvocation=Math.ceil(timing.finalizerBillableSeconds*plan.microUsdPerGiBSecond/2)+plan.microUsdPerRequest;
  const finalizerAllocated=plan.finalizer.maxInvocations*finalizerPerInvocation;
  const allocated = 6 * perInvocation + finalizerAllocated;
  if (allocated + plan.otherOverheadMicroUsd > overhead) throw new Error('validator does not fit existing overhead');
  const canonical = JSON.stringify([plan.functionArn, plan.codeHash, plan.scopeHash, 2048, plan.timeoutSeconds,
    plan.billedInitAllowanceSeconds, plan.rateId, plan.rateValidUntil, plan.microUsdPerGiBSecond,
    plan.microUsdPerRequest, plan.otherOverheadMicroUsd, overhead, deadline, allocated,
    [plan.finalizer.functionArn,plan.finalizer.memoryMiB,plan.finalizer.timeoutSeconds,plan.finalizer.billedInitAllowanceSeconds,
      plan.finalizer.maxInvocations,plan.finalizer.workerWindowSeconds,plan.finalizer.dispatchSlackSeconds,
      plan.finalizer.validationAndCommitMarginSeconds]]);
  return { perInvocationMicroUsd: perInvocation, finalizerAllocatedMicroUsd:finalizerAllocated, allocatedMicroUsd: allocated,
    planHash: contentHash(Buffer.from(canonical)), canonical };
}
