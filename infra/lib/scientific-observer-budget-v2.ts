import {contentHash} from './cloud-worker-contract.js';
export interface ObserverBudgetV2 {
 functionArn:string;workflowVersionArn:string;memoryMiB:256;timeoutSeconds:30;
 billedInitAllowanceSeconds:number;rateId:string;rateValidUntil:number;
 microUsdPerGiBSecond:number;microUsdPerRequest:number;microUsdPerTransition:number;
}
/** Conservative configured bound, not live prices or a funding operation.
 * One observer execution per each of6stages;64calls per execution. Allocate
 * inside otherOverhead alongside all remaining services, never double charge.
 */
export function allocateObserverBudgetV2(plan:ObserverBudgetV2,availableMicroUsd:number,campaignDeadline:number){
 const p=structuredClone(plan),fn=/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-scientific-observer:[1-9][0-9]*$/.exec(p.functionArn);
 const machine=/^arn:aws:states:us-east-1:([0-9]{12}):stateMachine:adaptive-rho-dev-scientific-observer:[1-9][0-9]*$/.exec(p.workflowVersionArn);
 const integer=(v:number,min:number,max:number)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw Error('invalid observer budget bound');};
 if(!fn||!machine||fn[1]!==machine[1]||p.memoryMiB!==256||p.timeoutSeconds!==30||!/^[A-Za-z0-9._-]{1,128}$/.test(p.rateId))throw Error('invalid observer budget identity');
 integer(campaignDeadline,1,Number.MAX_SAFE_INTEGER);integer(p.rateValidUntil,campaignDeadline,Number.MAX_SAFE_INTEGER);
 integer(p.billedInitAllowanceSeconds,1,120);for(const v of [p.microUsdPerGiBSecond,p.microUsdPerRequest,p.microUsdPerTransition,availableMicroUsd])integer(v,1,1000000);
 const calls=6*64,transitions=6*(4*64+3);
 const perCall=Math.ceil((p.timeoutSeconds+p.billedInitAllowanceSeconds)*p.microUsdPerGiBSecond/4)+p.microUsdPerRequest;
 const reservedMicroUsd=calls*perCall+transitions*p.microUsdPerTransition;
 if(reservedMicroUsd>availableMicroUsd)throw Error('observer exceeds allocated overhead');
 return {maxExecutions:6,maxCallsPerExecution:64,maxCalls:calls,maxTransitions:transitions,perCallMicroUsd:perCall,reservedMicroUsd,
  planHash:contentHash(Buffer.from(JSON.stringify([p,campaignDeadline,availableMicroUsd,calls,transitions,reservedMicroUsd])))};
}
