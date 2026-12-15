import {contentHash} from './cloud-worker-contract.js';
import {checkLaunchCodeV2, launchingDispatcherUpdateV2, scientificLaunchPoliciesV2, type LaunchCodeV2} from './scientific-launch-resources-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {reviewScientificRegistrationWindowV2} from './scientific-registration-window-v2.js';
import type {LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';
import type {DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const equal=(a:any,b:any)=>hash(a)===hash(b);
const increment=(arn:string)=>arn.replace(/:([1-9][0-9]*)$/,(_,n)=>`:${Number(n)+1}`);

/** Offline only. Caller must recheck live template hashes, numeric versions,
 * absence of work, code checksums and permissions before any approved deployment.
 * No extension of the durable 24h limit; immutable plan/settings remain unchanged. */
export function refreshLaunchExecutionV2(baseline:any,baselineHash:string,grant:LaunchAdmissionV2,plan:LaunchPlanV2,pins:DispatcherPinsV2,controller:LaunchCodeV2,dispatcher:LaunchCodeV2,now:number){
 if(hash(baseline)!==baselineHash)throw Error('unreviewed refresh baseline');
 reviewScientificRegistrationWindowV2(now,grant.deadline,7200);
 const next=structuredClone(baseline),r=next.Resources;
 const old:LaunchAdmissionV2=JSON.parse(r.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS);
 const oldPins:DispatcherPinsV2=JSON.parse(r.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS);
 if(grant.controllerArn!==increment(old.controllerArn)||grant.workflowArn!==increment(old.workflowArn)||pins.dispatcherArn!==increment(oldPins.dispatcherArn)
  ||!equal({...grant,controllerArn:old.controllerArn,workflowArn:old.workflowArn,deadline:old.deadline},old)
  ||!equal({...pins,dispatcherArn:oldPins.dispatcherArn},oldPins)
  ||!equal(JSON.parse(r.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_LAUNCH_PINS),old))throw Error('refresh changes more than deadline/numeric versions');
 const previous=scientificLaunchPoliciesV2(old,plan),policies=scientificLaunchPoliciesV2(grant,plan);
 if(!equal(previous.controller,policies.controller)||!equal(r.ScientificV2LaunchWorkflow.Properties.Definition,scientificLaunchWorkflowV2(old.controllerArn)))throw Error('launch baseline drift');
 const version=r.ScientificV2LaunchWorkflowVersion;
 if(version?.Type!=='AWS::StepFunctions::StateMachineVersion'||version.DeletionPolicy!=='Retain'||version.UpdateReplacePolicy!=='Retain'
  ||!equal(version.Properties,{StateMachineArn:{Ref:'ScientificV2LaunchWorkflow'},StateMachineRevisionId:{'Fn::GetAtt':['ScientificV2LaunchWorkflow','StateMachineRevisionId']}}))throw Error('workflow version retention/revision drift');
 const replacePolicy=(resource:any,name:string,before:any,after:any)=>{
  const candidates=resource.Properties.Policies.filter((p:any)=>p.PolicyName===name);
  if(candidates.length!==1||!equal(candidates[0].PolicyDocument,before))throw Error('launch policy drift');
  candidates[0].PolicyDocument=after;
 };
 replacePolicy(r.ScientificV2DispatcherRole,'StartBoundedScientificLaunch',previous.dispatcherAddition,policies.dispatcherAddition);
 replacePolicy(r.ScientificV2LaunchWorkflowRole,'BoundedScientificLaunch',previous.launchWorkflow,policies.launchWorkflow);
 const update=launchingDispatcherUpdateV2(pins,grant,plan,dispatcher);
 Object.assign(r.ScientificV2DispatcherFunction.Properties,{Code:update.Code,Environment:update.Environment});
 const code=checkLaunchCodeV2(controller,plan.account,'controller');
 if(equal(code,r.ScientificV2ControllerFunction.Properties.Code)||equal(update.Code,baseline.Resources.ScientificV2DispatcherFunction.Properties.Code))throw Error('fresh reviewed packages required');
 const variables={SCIENTIFIC_CONTROLLER_PINS:JSON.stringify(grant)};
 if(Buffer.byteLength(JSON.stringify(variables))>4096)throw Error('controller environment too large');
 Object.assign(r.ScientificV2ControllerFunction.Properties,{Code:code,Environment:{Variables:variables}});
 const added=['ScientificV2WindowControllerVersion','ScientificV2WindowDispatcherVersion'];
 if(added.some(id=>Object.hasOwn(r,id)))throw Error('window refresh already present');
 r[added[0]]={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{FunctionName:{Ref:'ScientificV2ControllerFunction'},CodeSha256:controller.sha256Base64}};
 r[added[1]]=update.newVersion;
 if(!equal(r.ScientificV2LaunchWorkflow.DependsOn,['ScientificV2ControllerVersion']))throw Error('workflow dependency drift');
 r.ScientificV2LaunchWorkflow.DependsOn=[added[0]];
 r.ScientificV2LaunchWorkflow.Properties.Definition=scientificLaunchWorkflowV2(grant.controllerArn);
 return {template:next,added,modified:['ScientificV2ControllerFunction','ScientificV2DispatcherFunction','ScientificV2DispatcherRole','ScientificV2LaunchWorkflowRole','ScientificV2LaunchWorkflow'],
  implicitRetainedReplacement:['ScientificV2LaunchWorkflowVersion']};
}

/** Works with both literal definitions and Fn::Join fragments. Only six exact
 * quoted/exact ARN occurrences change; intrinsic gate references are preserved. */
export function refreshLaunchParentTransportV2(definition:any,baselineHash:string,oldArn:string,newArn:string){
 if(hash(definition)!==baselineHash||!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*$/.test(oldArn)||newArn!==increment(oldArn))throw Error('unreviewed parent refresh');
 let count=0;
 function walk(v:any):any{
  if(typeof v==='string'){
   if(v===oldArn){count++;return newArn;}
   const chunks=v.split(JSON.stringify(oldArn));count+=chunks.length-1;return chunks.join(JSON.stringify(newArn));
  }
  if(Array.isArray(v))return v.map(walk);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,walk(x)]));
  return v;
 }
 const result=walk(definition);if(count!==6)throw Error('expected six dispatcher bindings');return result;
}

export function refreshLaunchControlV2(baseline:any,baselineHash:string,oldArn:string,newArn:string){
 if(hash(baseline)!==baselineHash)throw Error('unreviewed control baseline');
 const next=structuredClone(baseline),r=next.Resources;
 const workflow=r.ScientificV2Workflow80641A01,policy=r.ScientificV2RoleDefaultPolicy9858D04E;
 if(workflow?.Type!=='AWS::StepFunctions::StateMachine'||workflow.Properties.StateMachineName!=='adaptive-rho-dev-scientific-v2'||policy?.Type!=='AWS::IAM::Policy')throw Error('control resource drift');
 const d=workflow.Properties.DefinitionString;
 workflow.Properties.DefinitionString=refreshLaunchParentTransportV2(d,hash(d),oldArn,newArn);
 const candidates=policy.Properties.PolicyDocument.Statement.filter((s:any)=>equal(s,{Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:oldArn,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}));
 if(candidates.length!==1)throw Error('parent invoke policy drift');
 candidates[0].Resource=newArn;
 return {template:next,added:[],modified:['ScientificV2Workflow80641A01','ScientificV2RoleDefaultPolicy9858D04E']};
}
