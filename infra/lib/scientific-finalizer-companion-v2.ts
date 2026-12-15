import {scientificStagesV2} from './scientific-work-contract-v2.js';
import {parseFinalizerRequestV2} from './scientific-finalizer-request-v2.js';
import {encodeFinalizerEnvelopeV2} from './scientific-finalizer-envelope-v2.js';
import {finalizerInvokeStateV2} from './scientific-finalizer-invoke-state-v2.js';

export interface FinalizerCompanionScopeV2 {campaignId:string;configurationHash:string;functionArn:string;}
function checkScope(s:FinalizerCompanionScopeV2){
 if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(s.campaignId)||!/^sha256:[a-f0-9]{64}$/.test(s.configurationHash))
  throw Error('invalid companion scope');
 finalizerInvokeStateV2(s.functionArn);
}
/** Trusted preparation only. Contains callback capability: no logging. Does not
 * start execution, fund grants or treat a worker-produced request as authority. */
export function prepareFinalizerCompanionInputV2(scope:FinalizerCompanionScopeV2,payload:Uint8Array,grantHash:string){
 checkScope(scope);const bytes=Buffer.from(payload),r=parseFinalizerRequestV2(bytes);
 if(r.proposed.experiment_id!==scope.campaignId||r.proposed.configuration_hash!==scope.configurationHash
  ||!/^sha256:[a-f0-9]{64}$/.test(grantHash))throw Error('companion request scope mismatch');
 return {stage:r.stage,mode:r.mode,deadline:r.deadline,grantHash,envelope:encodeFinalizerEnvelopeV2(bytes)};
}
/** Standalone STANDARD companion, not a successor of the main callback wait.
 * Definitions fix all table/key/function scopes. Runtime input cannot supply a
 * transaction or select another function/table. Every fresh execution reserves
 * one of the same 12 slots; Invoke also rejects AWS redrive/retry context.
 * Not deployment-ready until trusted starter, cost/IAM and envelope-version gates.
 */
export function finalizerCompanionDefinitionV2(scope:FinalizerCompanionScopeV2){
 const s=structuredClone(scope);checkScope(s);
 const table='adaptive-rho-dev-control-metadata',pk=`SCIENTIFIC_CAMPAIGN#${s.campaignId}`;
 const expr=(v:string)=>`{% ${v} %}`;
 const inputValid=`$count($keys($states.input)) = 5 and `+
  `$type($states.input.deadline) = "number" and $floor($states.input.deadline) = $states.input.deadline and `+
  `$states.input.deadline > $floor($millis()/1000) and $states.input.deadline <= $floor($millis()/1000)+120 and `+
  `$type($states.input.grantHash) = "string" and $exists($match($states.input.grantHash, /^sha256:[a-f0-9]{64}$/)) and `+
  `$count($keys($states.input.envelope)) = 3 and $states.input.envelope.transport = "scientific-finalizer-base64-v1" and `+
  `$type($states.input.envelope.request_hash) = "string" and $exists($match($states.input.envelope.request_hash, /^sha256:[a-f0-9]{64}$/)) and `+
  `$type($states.input.envelope.request_base64) = "string" and $length($states.input.envelope.request_base64) <= 87384`;
 const choices:any[]=[],states:Record<string,any>={};
 for(const stage of scientificStagesV2)for(const mode of ['initial','resume']){
  const name=`Reserve_${stage}_${mode}`;
  choices.push({Condition:expr(`(${inputValid}) and $states.input.stage = "${stage}" and $states.input.mode = "${mode}"`),Next:name});
  const items:any[]=[{ConditionCheck:{TableName:table,Key:{pk:{S:`SCIENTIFIC_VALIDATOR_GRANT#${s.campaignId}`},sk:{S:'VALIDATOR_GRANT'}},
   ConditionExpression:'grant_hash = :grant AND configuration_hash = :config AND funded = :yes AND cancelled = :no AND deadline >= :deadline AND #plan.finalizer.maxInvocations = :slots AND #plan.finalizer.functionArn = :function',
   ExpressionAttributeNames:{'#plan':'plan'},ExpressionAttributeValues:{':grant':{S:expr('$states.input.grantHash')},':config':{S:s.configurationHash},
    ':yes':{Bool:true},':no':{Bool:false},':deadline':{N:expr('$string($states.input.deadline)')},':slots':{N:'12'},':function':{S:s.functionArn}}}}];
  if(mode==='resume')items.push({ConditionCheck:{TableName:table,Key:{pk:{S:pk},sk:{S:`FINALIZER_DISPATCH#${stage}#initial`}},
   ConditionExpression:'grant_hash = :grant',ExpressionAttributeValues:{':grant':{S:expr('$states.input.grantHash')}}}});
  items.push({Put:{TableName:table,Item:{pk:{S:pk},sk:{S:`FINALIZER_DISPATCH#${stage}#${mode}`},grant_hash:{S:expr('$states.input.grantHash')},
   payload_hash:{S:expr('$states.input.envelope.request_hash')},function_arn:{S:s.functionArn},deadline:{N:expr('$string($states.input.deadline)')},outcome:{S:'UNKNOWN'}},
   ConditionExpression:'attribute_not_exists(pk)'}});
  states[name]={Type:'Task',Resource:'arn:aws:states:::aws-sdk:dynamodb:transactWriteItems',TimeoutSeconds:10,
   Arguments:{TransactItems:items},Output:expr('$states.input'),Next:'Invoke',
   Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'Unconfirmed'}]};
 }
 states.Check={Type:'Choice',Choices:choices,Default:'Rejected'};
 states.Invoke={...finalizerInvokeStateV2(s.functionArn),Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'Unconfirmed'}]};
 states.Rejected={Type:'Fail',Error:'InvalidFinalizerRequest',Cause:'Request did not match frozen companion scope'};
 states.Unconfirmed={Type:'Fail',Error:'FinalizerUnconfirmed',Cause:'Reconcile durable state; no automatic retry'};
 return {QueryLanguage:'JSONata',StartAt:'Check',TimeoutSeconds:210,States:states};
}
