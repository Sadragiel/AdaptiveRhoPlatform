/** Bounded asynchronous progression of ONE already approved transaction.
 * Waiting is not an approval boundary. Only in-progress AWS states are polled;
 * exceptions, ambiguous missing writes and scope failures are never retried.
 * No wall-clock sleeps or network calls in this domain-level module itself. */
import assert from 'node:assert/strict';
import {advanceReleaseTransaction,type ReleaseInProgressAdoption,type CfnReleasePhase,type ReleaseTransactionPlan,type ReleaseJournal,type ReleaseTransactionPorts} from './adaptive-release-transaction.js';

export interface ReleaseProgressOptions {
  mode:'prepare'|'execute'|'reconcile'; authorizedPlanHash?:string;
  adoption?:ReleaseInProgressAdoption;
  maximumPolls:number; intervalMilliseconds:number;
  wait(milliseconds:number):Promise<void>;
  /** Allows the future group runner to report meaningful progress while waiting. */
  progress(result:Awaited<ReturnType<typeof advanceReleaseTransaction>>):Promise<void>;
}
export async function progressAdaptiveRelease<Phase extends CfnReleasePhase>(plan:ReleaseTransactionPlan<Phase>,journal:ReleaseJournal,
 ports:ReleaseTransactionPorts<Phase>,options:ReleaseProgressOptions){
  assert(Number.isSafeInteger(options.maximumPolls)&&options.maximumPolls>=0&&options.maximumPolls<=120);
  assert(Number.isSafeInteger(options.intervalMilliseconds)&&options.intervalMilliseconds>=1000&&options.intervalMilliseconds<=15000);
  assert(options.maximumPolls*options.intervalMilliseconds<=600000,'single-session polling horizon exceeds ten minutes');
  let writes=0;
  for(let poll=0;;poll++){
    const result=await advanceReleaseTransaction(plan,journal,ports,options.mode,options.authorizedPlanHash,options.adoption);
    writes+=result.awsWrites;await options.progress(result);
    if(!['pending-change-set','pending-readback'].includes(result.status))return {...result,awsWrites:writes,polls:poll};
    if(poll===options.maximumPolls)return {...result,awsWrites:writes,polls:poll,pollingBoundReached:true};
    // A fresh review/preflight is performed by the protocol before an eventual
    // execute. Polling cannot refresh the plan's expiry or increase its scope.
    await options.wait(options.intervalMilliseconds);
  }
}
