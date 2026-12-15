import {parseScientificWorkV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {parseScientificDispatchV2,type ScientificDispatchV2} from './scientific-dispatch-v2.js';

/** Trusted-host plan, never deserialized from a queue message. One attempt only;
 * execution fan-out and recovery are separate reviewed controller operations. */
export interface StageControllerPlanV2 {
 campaignId:string;configurationHash:string;stage:ScientificStageV2;attempt:string;
 executionArn:string;launchToken:string;dispatch:ScientificDispatchV2;requirePilotEntrypoint?:true;
}
export interface StageControllerPortsV2 {
 inspectWorkflow(campaign:string,hash:string,execution:string):Promise<void>;
 reserveInputs(body:string,stage:ScientificStageV2,attempt:string):Promise<{created:boolean}>;
 bindDispatch(body:string,stage:ScientificStageV2,attempt:string,dispatch:ScientificDispatchV2):Promise<void>;
 launch(body:string,plan:StageControllerPlanV2,signal:AbortSignal):Promise<{taskArn:string}>;
}
/** Compose durable input reservation -> dispatch binding -> existing safe launcher.
 * Duplicate or uncertain reservations STOP; no automatic retries, delete, refund
 * or callback. Concrete host must bind ports to the campaign store and
 * launchScientificAttemptV2, supply immutable settings and enforce invocation budget.
 */
export async function controlScientificStageAttemptV2(body:string,plan:StageControllerPlanV2,
 ports:StageControllerPortsV2,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 const p=structuredClone(plan),work=parseScientificWorkV2(body,p.stage);
 p.dispatch=parseScientificDispatchV2(p.dispatch,work);
 const account=p.dispatch.cluster.split(':')[4];
 if(work.experiment_id!==p.campaignId||work.configuration_hash!==p.configurationHash
  ||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.campaignId)
  ||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(p.attempt)
  ||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(p.launchToken)
  ||!new RegExp(`^arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}$`).test(p.executionArn))throw Error('invalid trusted stage plan');
 const active=()=>{signal.throwIfAborted();const now=clock();if(!Number.isSafeInteger(now)||now<0||now>=p.dispatch.deadline)throw Error('stage launch deadline expired');};
 active();await ports.inspectWorkflow(p.campaignId,p.configurationHash,p.executionArn);active();
 const reservation=await ports.reserveInputs(body,p.stage,p.attempt);active();
 if(reservation.created!==true)throw Error('existing stage attempt: reconcile without resubmission');
 await ports.bindDispatch(body,p.stage,p.attempt,p.dispatch);active();
 await ports.inspectWorkflow(p.campaignId,p.configurationHash,p.executionArn);active();
 return ports.launch(body,p,signal);
}
