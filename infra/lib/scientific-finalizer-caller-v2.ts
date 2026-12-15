import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {LambdaClient} from '@aws-sdk/client-lambda';
import type {CampaignEnvelopeV2} from './scientific-campaign-v2.js';
import {allocateValidatorBudgetV2,type ValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {checkFinalizerWorkerWindowV2} from './scientific-finalizer-profile-v2.js';
import {parseFinalizerRequestV2} from './scientific-finalizer-request-v2.js';
import {dispatchFinalizerV2} from './scientific-finalizer-dispatch-v2.js';
import {finalizerInvokePortV2} from './scientific-finalizer-invoke-v2.js';
import {contentHash} from './cloud-worker-contract.js';

/** Trusted host configuration, never supplied by a work message. Construction
 * performs no I/O or funding. Caller host deployment/launch needs separate approval.
 * Lambda must use the verified numeric finalizer version from deployment readback.
 */
export function createFinalizerCallerV2(host:{account:string;campaignId:string;configurationHash:string;
 executionArn:string;campaignDeadline:number;envelope:CampaignEnvelopeV2;plan:ValidatorBudgetV2},
 clients:{ddb:DynamoDBDocumentClient;lambda:LambdaClient},clock=()=>Math.floor(Date.now()/1000)) {
 const h=structuredClone(host);
 if(!/^[0-9]{12}$/.test(h.account)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(h.campaignId)
  ||!/^sha256:[a-f0-9]{64}$/.test(h.configurationHash)
  ||!h.executionArn.startsWith(`arn:aws:states:us-east-1:${h.account}:execution:`)
  ||![h.plan.functionArn,h.plan.finalizer.functionArn].every(a=>a.startsWith(`arn:aws:lambda:us-east-1:${h.account}:function:`))
  ||h.plan.functionArn===h.plan.finalizer.functionArn)throw new Error('invalid finalizer caller host');
 checkFinalizerWorkerWindowV2(h.plan.finalizer,h.envelope);
 const allocation=allocateValidatorBudgetV2(h.plan,h.envelope.overheadMicroUsd,h.campaignDeadline);
 const grantHash=contentHash(Buffer.from(JSON.stringify([h.campaignId,h.configurationHash,allocation.planHash])));
 const invoke=finalizerInvokePortV2(clients.lambda);
 return async(payload:Uint8Array,signal:AbortSignal)=>{
  signal.throwIfAborted();const bytes=Buffer.from(payload),r=parseFinalizerRequestV2(bytes),now=clock();
  if(!Number.isSafeInteger(now)||now<0||r.proposed.experiment_id!==h.campaignId
   ||r.proposed.configuration_hash!==h.configurationHash||r.executionArn!==h.executionArn
   ||r.deadline>h.campaignDeadline||r.deadline<=now
   ||r.deadline-now>h.plan.finalizer.timeoutSeconds
   ||r.validatorDeadline<=now||r.validatorDeadline-now>h.plan.timeoutSeconds+h.plan.billedInitAllowanceSeconds
   ||r.deadline-r.validatorDeadline<h.plan.finalizer.validationAndCommitMarginSeconds)
   throw new Error('finalizer caller scope or timing mismatch');
  if(await clients.ddb.config.region()!=='us-east-1'||await clients.lambda.config.region()!=='us-east-1'
   ||await clients.lambda.config.maxAttempts()!==1)throw new Error('invalid caller SDK configuration');
  await dispatchFinalizerV2(clients.ddb,'adaptive-rho-dev-control-metadata',{
   campaignId:h.campaignId,configurationHash:h.configurationHash,grantHash,functionArn:h.plan.finalizer.functionArn,
   stage:r.stage,mode:r.mode,payload:bytes,deadline:r.deadline},invoke,signal,clock);
 };
}
