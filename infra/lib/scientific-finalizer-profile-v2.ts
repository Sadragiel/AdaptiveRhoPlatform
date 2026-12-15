import type { CampaignEnvelopeV2 } from './scientific-campaign-v2.js';
import { scientificStagesV2 } from './scientific-work-contract-v2.js';
import { checkScientificCampaignTimingV2 } from './scientific-smoke-timing-v2.js';

/** Dedicated scientific finalizer profile. No change to legacy coordinator.
 * Stage deadline covers worker and finalizer sequentially; validator executes
 * inside finalizer, so it is checked for containment rather than added twice. */
export interface FinalizerProfileV2 {
  functionArn:string;
  memoryMiB: 512; timeoutSeconds:number; billedInitAllowanceSeconds:number;
  maxInvocations:12; workerWindowSeconds:number; dispatchSlackSeconds:number;
  validationAndCommitMarginSeconds:number;
}

/** Bind timing to the registered worker envelope, rather than trusting an
 * independently supplied shorter worker window. The extra minute is the same
 * watchdog-delay allowance used by campaign admission/cost estimation. This is
 * a configured allowance, not an AWS scheduling-latency guarantee. */
export function checkFinalizerWorkerWindowV2(p:FinalizerProfileV2,envelope:CampaignEnvelopeV2) {
  if(!envelope.stages||!Number.isSafeInteger(envelope.stopGraceSeconds)
    ||envelope.stopGraceSeconds<1||envelope.stopGraceSeconds>120)throw new Error('invalid worker timing envelope');
  const pilot=envelope.pilotTiming===undefined?undefined:checkScientificCampaignTimingV2(envelope).pilot;
  if(pilot && p.billedInitAllowanceSeconds+p.timeoutSeconds+p.dispatchSlackSeconds>210)
    throw new Error('pilot finalizer cannot fit after aggregate handoff');
  let longest=0;
  for(const stage of scientificStagesV2){
    // The long execution starts finalization only after verified collection.
    // The configured workerWindowSeconds still covers all short stages.
    if(pilot && stage==='execution')continue;
    const seconds=envelope.stages[stage]?.taskDeadlineSeconds;
    if(!Number.isSafeInteger(seconds)||seconds<1||seconds>600)throw new Error('invalid worker stage deadline');
    longest=Math.max(longest,seconds);
  }
  const required=longest+60+envelope.stopGraceSeconds;
  if(!Number.isSafeInteger(p.workerWindowSeconds)||p.workerWindowSeconds<required)
    throw new Error('finalizer worker window understates registered worker envelope');
  return required;
}
export function checkFinalizerProfileV2(p:FinalizerProfileV2,validatorTimeout:number,validatorInit:number) {
  const bound=(v:number,min:number,max:number)=>{
    if(!Number.isSafeInteger(v)||v<min||v>max)throw new Error('invalid finalizer timing bound');};
  if(!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(p.functionArn)
    ||p.memoryMiB!==512||p.maxInvocations!==12)throw new Error('unsupported finalizer profile');
  bound(p.timeoutSeconds,1,840);bound(p.billedInitAllowanceSeconds,1,120);
  bound(p.workerWindowSeconds,1,840);bound(p.dispatchSlackSeconds,1,120);
  bound(p.validationAndCommitMarginSeconds,15,120);bound(validatorTimeout,1,600);bound(validatorInit,1,120);
  if(validatorTimeout+validatorInit+p.validationAndCommitMarginSeconds>p.timeoutSeconds)
    throw new Error('validator cannot fit finalizer timeout');
  const stageSeconds=p.workerWindowSeconds+p.billedInitAllowanceSeconds+p.timeoutSeconds+p.dispatchSlackSeconds;
  if(stageSeconds>900)throw new Error('combined stage exceeds 900 seconds');
  return {stageSeconds,finalizerBillableSeconds:p.timeoutSeconds+p.billedInitAllowanceSeconds};
}
