import {allocateValidatorBudgetV2,type ValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {contentHash} from './cloud-worker-contract.js';

export interface CloudCallerProfileV2 {
 functionArn:string;memoryMiB:256;timeoutSeconds:number;billedInitAllowanceSeconds:number;
 maxInvocations:number;dispatchAndResponseMarginSeconds:number;
}
/** Pure admission calculation. Caller waiting time is billed in addition to the
 * nested finalizer/validator, but fits INSIDE the existing overhead reserve.
 * No grant-schema changes: split otherOverhead into caller and remaining services.
 * Invocation cap must be enforced before the cloud caller starts, not inside it.
 */
export function allocateCloudCallerBudgetV2(plan:ValidatorBudgetV2,caller:CloudCallerProfileV2,
 otherServicesMicroUsd:number,overheadMicroUsd:number,campaignDeadline:number) {
 const c=structuredClone(caller),p=structuredClone(plan);
 const n=(x:number,min:number,max:number)=>{if(!Number.isSafeInteger(x)||x<min||x>max)throw Error('invalid cloud caller bound');};
 const arn=/^arn:aws:lambda:us-east-1:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/;
 const owner=arn.exec(c.functionArn)?.[1];
 if(!owner||arn.exec(p.functionArn)?.[1]!==owner||arn.exec(p.finalizer.functionArn)?.[1]!==owner
  ||c.functionArn===p.functionArn||c.functionArn===p.finalizer.functionArn||c.memoryMiB!==256)
  throw Error('invalid cloud caller identity');
 n(c.timeoutSeconds,1,900);n(c.billedInitAllowanceSeconds,1,120);n(c.maxInvocations,12,24);
 n(c.dispatchAndResponseMarginSeconds,1,120);n(otherServicesMicroUsd,1,1000000);
 // The caller waits synchronously while Lambda initializes/runs the finalizer.
 if(c.timeoutSeconds<p.finalizer.timeoutSeconds+p.finalizer.billedInitAllowanceSeconds+c.dispatchAndResponseMarginSeconds)
  throw Error('cloud caller timeout cannot contain finalizer');
 const stageSeconds=p.finalizer.workerWindowSeconds+c.billedInitAllowanceSeconds+c.timeoutSeconds;
 if(stageSeconds>900)throw Error('cloud caller exceeds stage deadline');
 // Validate source rate data before arithmetic, without relying on free-tier credits.
 allocateValidatorBudgetV2(p,overheadMicroUsd,campaignDeadline);
 const perInvocationMicroUsd=Math.ceil((c.timeoutSeconds+c.billedInitAllowanceSeconds)*p.microUsdPerGiBSecond/4)+p.microUsdPerRequest;
 const callerAllocatedMicroUsd=c.maxInvocations*perInvocationMicroUsd;
 p.otherOverheadMicroUsd=callerAllocatedMicroUsd+otherServicesMicroUsd;
 const allocation=allocateValidatorBudgetV2(p,overheadMicroUsd,campaignDeadline);
 return {plan:p,allocation,callerAllocatedMicroUsd,perInvocationMicroUsd,stageSeconds,
  remainingServicesMicroUsd:otherServicesMicroUsd,
  totalOverheadMicroUsd:allocation.allocatedMicroUsd+p.otherOverheadMicroUsd,
  callerBindingHash:contentHash(Buffer.from(JSON.stringify([allocation.planHash,c])))};
}
