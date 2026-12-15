import {contentHash} from './cloud-worker-contract.js';
import {scientificLaunchResourcesV2,launchingDispatcherUpdateV2,type LaunchCodeV2} from './scientific-launch-resources-v2.js';
import type {LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';
import type {DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
/** Offline reviewed-baseline patch. No SDK clients, uploads or CloudFormation
 * operations. Caller must compare baseline hash against a fresh live export. */
export function patchLaunchExecutionTemplateV2(baseline:any,hash:string,grant:LaunchAdmissionV2,plan:LaunchPlanV2,pins:DispatcherPinsV2,controller:LaunchCodeV2,dispatcher:LaunchCodeV2){
 if(contentHash(Buffer.from(JSON.stringify(baseline)))!==hash||!baseline.Resources)throw Error('unreviewed launch baseline');
 const next=structuredClone(baseline),r=next.Resources;
 if(r.ScientificV2DispatcherFunction?.Type!=='AWS::Lambda::Function'||r.ScientificV2DispatcherFunction.Properties.FunctionName!=='adaptive-rho-dev-scientific-dispatcher'
  ||r.ScientificV2DispatcherRole?.Type!=='AWS::IAM::Role'||r.ScientificV2DispatcherRole.Properties.RoleName!=='adaptive-rho-dev-scientific-dispatcher')throw Error('dispatcher baseline mismatch');
 const additions:any=scientificLaunchResourcesV2(grant,plan,controller),update=launchingDispatcherUpdateV2(pins,grant,plan,dispatcher);
 additions.ScientificV2LaunchingDispatcherVersion=update.newVersion;
 for(const [id,value]of Object.entries(additions)){if(Object.hasOwn(r,id))throw Error('launch additions already exist');r[id]=value;}
 Object.assign(r.ScientificV2DispatcherFunction.Properties,{Code:update.Code,Environment:update.Environment});
 const policies=r.ScientificV2DispatcherRole.Properties.Policies;
 if(!Array.isArray(policies)||policies.some((p:any)=>p.PolicyName==='StartBoundedScientificLaunch'))throw Error('dispatcher policies mismatch');
 policies.push({PolicyName:'StartBoundedScientificLaunch',PolicyDocument:update.policyAddition});
 return {template:next,added:Object.keys(additions),modified:['ScientificV2DispatcherFunction','ScientificV2DispatcherRole']};
}
/** Preserve the actual parent gates, cancellation states, timeouts and routes.
 * Only six dispatch transports change. Separate parent-role Invoke grant and
 * deployment approval remain mandatory; no automatic campaign execution. */
export function patchLaunchParentDefinitionV2(baseline:any,hash:string,dispatcherArn:string){
 if(contentHash(Buffer.from(JSON.stringify(baseline)))!==hash||!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-dispatcher:(?:[2-9]|[1-9][0-9]+)$/.test(dispatcherArn))throw Error('unreviewed launch parent');
 const next=structuredClone(baseline);
 for(const stage of scientificStagesV2){const state=next.States?.[`Dispatch${stage[0].toUpperCase()+stage.slice(1)}`];
  if(!state||state.Resource!=='arn:aws:states:::sqs:sendMessage.waitForTaskToken'||state.TimeoutSeconds!==900||state.Retry!==undefined||state.Parameters?.MessageBody?.task_class!==stage)throw Error('parent dispatch baseline drift');
  const work=state.Parameters.MessageBody;state.Resource='arn:aws:states:::lambda:invoke.waitForTaskToken';
  state.Parameters={FunctionName:dispatcherArn,Payload:{work,'executionArn.$':'$$.Execution.Id','enteredTime.$':'$$.State.EnteredTime'}};
 }
 return {definition:next,parentRoleAddition:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:dispatcherArn,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}]}};
}
