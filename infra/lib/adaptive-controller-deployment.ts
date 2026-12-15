import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveRegistryProfile,type AdaptiveRegistryProfile} from './adaptive-registered-hosts.js';

const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v)));
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))throw Error('invalid controller deployment fields');};
const integer=(v:unknown,lo:number,hi:number)=>Number.isSafeInteger(v)&&(v as number)>=lo&&(v as number)<=hi;
export interface AdaptiveControllerDeployment {
 schemaVersion:'14B.adaptive-controller-deployment.1';profile:AdaptiveRegistryProfile;completionFunctionArn:string;
 deadline:number;maximumTicks:number;costEvidenceHash:string;maximumMicroUsd:number;
 scheduler:{intervalSeconds:number;taskTimeoutSeconds:number;workflowTimeoutSeconds:number};completionTimeoutSeconds:number;
}
/** Static projection of the existing runtime-generated workflow. No fabricated
 * grant, source bundle, initial-session hash or unobserved Lambda version is
 * needed. Parity tests compare this entire ASL, including strings/types/order,
 * with adaptiveControllerCompletionWorkflow across varying dynamic lineage.
 * This is a deployment renderer, NOT a second controller or authority to run. */
export function adaptiveControllerDeploymentDefinition(input:AdaptiveControllerDeployment){
 exact(input,['schemaVersion','profile','completionFunctionArn','deadline','maximumTicks','costEvidenceHash','maximumMicroUsd','scheduler','completionTimeoutSeconds']);
 exact(input.scheduler,['intervalSeconds','taskTimeoutSeconds','workflowTimeoutSeconds']);
 const p=parseAdaptiveRegistryProfile(encode(input.profile),hash(input.profile)),a=p.runtime.cluster.split(':')[4],s=input.scheduler,
  m=new RegExp(`^arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-completion:([1-9][0-9]{0,8})$`).exec(input.completionFunctionArn),
  lifetime=input.maximumTicks*s.taskTimeoutSeconds+(input.maximumTicks-1)*s.intervalSeconds+input.completionTimeoutSeconds;
 if(input.schemaVersion!=='14B.adaptive-controller-deployment.1'||p.executionEnvironment!=='aws'||!m||/[\r\n]/.test(input.completionFunctionArn)||
  !integer(input.deadline,1,Number.MAX_SAFE_INTEGER)||!integer(input.maximumTicks,1,128)||
  typeof input.costEvidenceHash!=='string'||input.costEvidenceHash.length!==71||!/^sha256:[a-f0-9]{64}$/.test(input.costEvidenceHash)||
  !integer(input.maximumMicroUsd,1,1000000)||!integer(s.intervalSeconds,1,30)||!integer(s.taskTimeoutSeconds,2,125)||
  !integer(s.workflowTimeoutSeconds,s.taskTimeoutSeconds,3600)||!integer(input.completionTimeoutSeconds,2,125)||lifetime>s.workflowTimeoutSeconds)
  throw Error('unbounded static controller deployment');
 const execution=`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-adaptive-controller:${p.controller.executionName}`,
  controller=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-controller:${p.controller.functionVersion}`,
  expr=(x:string)=>`{% ${x} %}`,gate=(fn:string)=>expr(`($assert($states.context.Execution.Id = ${encode(execution)},"Execution scope"); $assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0,"Redrive forbidden"); $assert($states.context.State.RetryCount = 0,"Retry forbidden"); $assert($floor($millis()/1000) < ${input.deadline},"Deadline expired"); ${encode(fn)})`),
  states:Record<string,any>={};
 for(let i=0;i<input.maximumTicks;i++){
  states['Tick'+i]={Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:s.taskTimeoutSeconds,
   Arguments:{FunctionName:gate(controller),InvocationType:'RequestResponse',Payload:{schemaVersion:'14B.adaptive-tick-request.1',executionArn:expr('$states.context.Execution.Id'),sequence:i}},
   Output:expr(`($assert($states.result.ExecutedVersion = "${p.controller.functionVersion}","Controller version"); $assert($states.result.Payload.schemaVersion = "14B.adaptive-tick-result.1" and $states.result.Payload.campaign = ${encode(p.adaptiveCampaign)} and $states.result.Payload.sequence = ${i},"Controller identity"); $assert($states.result.Payload.costEvidenceHash = ${encode(input.costEvidenceHash)} and $states.result.Payload.reservationIsBilledCost = false and $states.result.Payload.estimatedCostMicroUsd >= 0 and $states.result.Payload.estimatedCostMicroUsd <= ${input.maximumMicroUsd},"Controller cost"); $states.result.Payload)`),
   Next:'Inspect'+i,Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'NeedsAttention'}]};
  states['Inspect'+i]={Type:'Choice',Choices:[{Condition:expr('$states.input.status = "completed"'),Next:'CompleteAdaptive'},
   ...(i+1<input.maximumTicks?[{Condition:expr('$states.input.status in ["progress","draining"]'),Next:'Wait'+i}]:[])],Default:'NeedsAttention'};
  if(i+1<input.maximumTicks)states['Wait'+i]={Type:'Wait',Seconds:s.intervalSeconds,Next:'Tick'+(i+1)};
 }
 states.Completed={Type:'Succeed'};states.NeedsAttention={Type:'Fail',Error:'AdaptiveControllerNeedsAttention',Cause:'Bound reached or result uncertain; inspect durable state, no automatic retry'};
 states.CompleteAdaptive={Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:input.completionTimeoutSeconds,
  Arguments:{FunctionName:gate(input.completionFunctionArn),InvocationType:'RequestResponse',Payload:{operation:'complete',executionArn:expr('$states.context.Execution.Id'),
   work:expr(`($assert($states.context.Execution.Input.work.experiment_id = ${encode(p.parentCampaign)},"Parent scope"); $assert($type($states.context.Execution.Input.work.task_token) = "string","Completion capability absent"); $states.context.Execution.Input.work)`)}},
  Output:expr(`($assert($states.result.ExecutedVersion = "${m[1]}","Completion version"); $assert($states.result.Payload.schemaVersion = "14B.adaptive-host-completed.1" and $states.result.Payload.experimentId = ${encode(p.parentCampaign)} and $states.result.Payload.callbackAcknowledged = true,"Completion result"); $assert($type($states.result.Payload.completionHash) = "string" and $length($states.result.Payload.completionHash) = 71 and $exists($match($states.result.Payload.completionHash,/^sha256:[a-f0-9]{64}$/)),"Completion hash"); {"schemaVersion":"14B.adaptive-controller-completed.1","experimentId":$states.result.Payload.experimentId,"completionHash":$states.result.Payload.completionHash,"callbackAcknowledged":true})`),
  Next:'Completed',Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'NeedsAttention'}]};
 return {definition:{QueryLanguage:'JSONata',StartAt:'Tick0',TimeoutSeconds:s.workflowTimeoutSeconds,States:states},
  controllerFunctionArn:controller,completionFunctionArn:input.completionFunctionArn,maximumScheduleSeconds:lifetime,launchAuthorized:false};
}
