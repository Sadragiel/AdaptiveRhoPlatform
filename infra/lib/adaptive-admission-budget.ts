import {contentHash} from './cloud-worker-contract.js';
import {estimateEnvelope,type RateSnapshot} from './execution-envelope.js';
import {parseAdaptiveControllerScope,type AdaptiveControllerScope} from './adaptive-controller-scope.js';
import {adaptiveGatewayCallsPerStart} from './adaptive-worker-limits.js';

const integer=(n:unknown,lo:number,hi:number):n is number=>Number.isSafeInteger(n)&&(n as number)>=lo&&(n as number)<=hi;
const hash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))throw Error('invalid adaptive budget fields');};
export const adaptiveLambdaServices=['controller','gateway','watchdog','completion','admission'] as const;
export const adaptiveOtherServices=['dynamodb','s3','kms','logs','network','retention'] as const;
type LambdaService=typeof adaptiveLambdaServices[number];
interface LambdaAllowance {calls:number;memoryMiB:number;timeoutSeconds:number;initializationSeconds:number}
export interface AdaptiveAdmissionBudget {
 schemaVersion:'14B.adaptive-admission-budget.1';evidenceHash:string;windowStart:number;deadline:number;
 rates:RateSnapshot;lambdaGiBSecondMicroUsd:number;lambdaRequestMicroUsd:number;transitionMicroUsd:number;
 lambdas:Record<LambdaService,LambdaAllowance>;maximumTransitions:number;
 // Explicit disjoint allowances from a reviewed request/byte/retention inventory.
 // These are not arbitrary "free overhead" remaining in the parent reservation.
 otherServices:Record<typeof adaptiveOtherServices[number],number>;
}
/** Conservative additional reservation. Does not discover prices, authorize
 * money, claim an invoice ceiling, or prove deployed invocation/request caps.
 * Admission stays disarmed until a separate host/IaC review proves those caps. */
export function allocateAdaptiveAdmissionBudget(plan:AdaptiveAdmissionBudget,scope:AdaptiveControllerScope,parentReserved:number,now:number){
 plan=structuredClone(plan);scope=parseAdaptiveControllerScope(Buffer.from(JSON.stringify(scope)),contentHash(Buffer.from(JSON.stringify(scope))));
 exact(plan,['schemaVersion','evidenceHash','windowStart','deadline','rates','lambdaGiBSecondMicroUsd','lambdaRequestMicroUsd','transitionMicroUsd','lambdas','maximumTransitions','otherServices']);
 exact(plan.rates,['id','validUntilEpochSeconds','cpuMicroUsdPerSecond','memoryMicroUsdPerGiBSecond','ipv4MicroUsdPerSecond']);
 exact(plan.lambdas,[...adaptiveLambdaServices]);exact(plan.otherServices,[...adaptiveOtherServices]);
 if(plan.schemaVersion!=='14B.adaptive-admission-budget.1'||!hash(plan.evidenceHash)||scope.cost.evidenceHash!==plan.evidenceHash||
  !integer(now,0,Number.MAX_SAFE_INTEGER)||!integer(plan.windowStart,0,now)||!integer(plan.deadline,now+1,plan.windowStart+57600)||
  plan.deadline!==scope.deadline||plan.rates.validUntilEpochSeconds<plan.deadline||!integer(parentReserved,1,1000000)||
  [plan.lambdaGiBSecondMicroUsd,plan.lambdaRequestMicroUsd,plan.transitionMicroUsd].some(n=>!integer(n,1,1000000))||
  !integer(plan.maximumTransitions,3*scope.maximumTicks+12,100000))throw Error('unbounded adaptive budget/window');
 const worker=estimateEnvelope({version:'14A.1',region:'us-east-1',environment:'dev',imageDigest:scope.runtime.imageDigest,
  maxTaskStarts:scope.maximumStarts,maxConcurrentTasks:scope.maximumWorkers,taskDeadlineSeconds:scope.runtime.taskSeconds,
  stopGraceSeconds:scope.runtime.stopGraceSeconds,vcpu:1,memoryGiB:2,overheadMicroUsd:1,maximumMicroUsd:1000000},plan.rates,now);
 const perStart=(worker.reservedMicroUsd-1)/scope.maximumStarts;
 const minimumCalls:Record<LambdaService,number>={controller:scope.maximumTicks,gateway:scope.maximumStarts*adaptiveGatewayCallsPerStart(scope.maximumSamples),
  watchdog:Math.ceil((plan.deadline-plan.windowStart+60+scope.runtime.stopGraceSeconds)/60)+2,completion:2,admission:1};
 const lambdaCosts={} as Record<LambdaService,number>,lambdaPerCall={} as Record<LambdaService,number>;
 for(const name of adaptiveLambdaServices){const l=plan.lambdas[name];exact(l,['calls','memoryMiB','timeoutSeconds','initializationSeconds']);
  if(!integer(l.calls,minimumCalls[name],100000)||!integer(l.memoryMiB,128,10240)||l.memoryMiB%64!==0||
   !integer(l.timeoutSeconds,1,900)||!integer(l.initializationSeconds,1,120))throw Error('insufficient adaptive Lambda allowance');
  lambdaPerCall[name]=Math.ceil(l.memoryMiB*(l.timeoutSeconds+l.initializationSeconds)*plan.lambdaGiBSecondMicroUsd/1024)+plan.lambdaRequestMicroUsd;
  lambdaCosts[name]=l.calls*lambdaPerCall[name];
 }
 if(adaptiveOtherServices.some(s=>!integer(plan.otherServices[s],1,1000000)))throw Error('missing adaptive service allocation');
 const services=Object.values(lambdaCosts).reduce((a,b)=>a+b,0)+plan.maximumTransitions*plan.transitionMicroUsd+
  Object.values(plan.otherServices).reduce((a,b)=>a+b,0);
 // Charge conservatively through the same fixed/per-tick/per-start envelope
 // used by the actual controller. Extra per-start/tick margin is never refunded.
 const fixedMinimum=services-lambdaCosts.controller;
 if(scope.cost.perStartMicroUsd<perStart||scope.cost.perTickMicroUsd<lambdaPerCall.controller||
  scope.cost.fixedMicroUsd<fixedMinimum||plan.lambdas.controller.calls!==scope.maximumTicks)
  throw Error('controller envelope does not cover full adaptive allocation');
 const additional=scope.cost.maximumMicroUsd,total=parentReserved+additional;
 if(!integer(total,1,1000000))throw Error('combined parent/adaptive experiment cap exceeded');
 return Object.freeze({schemaVersion:'14B.adaptive-cost-allocation.1' as const,planHash:contentHash(Buffer.from(JSON.stringify(plan))),
  evidenceHash:plan.evidenceHash,parentReservedMicroUsd:parentReserved,additionalReservedMicroUsd:additional,combinedReservedMicroUsd:total,
  workerMinimumMicroUsd:worker.reservedMicroUsd-1,workerSecondsPerStart:worker.billableSecondsPerStart,lambdaCosts:Object.freeze(lambdaCosts),
  transitionsMicroUsd:plan.maximumTransitions*plan.transitionMicroUsd,otherServices:Object.freeze({...plan.otherServices}),
  modelMinimumMicroUsd:worker.reservedMicroUsd-1+services,refundMicroUsd:0 as const,launchAuthorized:false as const,billingVerified:false as const});
}
