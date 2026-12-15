/** Pure, explicit opt-in parent-template migration. Not an AWS runner or
 * authority to activate. Requires separate ExecutionPlane readiness/readback
 * and fresh approval of the complete two-stack cutover before deployment. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {scientificObservedWorkflowDefinitionV2} from './scientific-observed-workflow-v2.js';
import {scientificAdaptiveWorkflowDefinitionV2} from './scientific-adaptive-workflow-v2.js';
import {scientificStagesV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2} from './scientific-upstream-registry-v2.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),gateMarker='ADAPTIVE_MIGRATION_GATE_INTRINSIC',
 gate={'Fn::GetAtt':['ScientificV2GateBCAB9F22','Arn']},workflowId='ScientificV2Workflow80641A01',policyId='ScientificV2RoleDefaultPolicy9858D04E',
 queues=Object.fromEntries(scientificStagesV2.map(s=>[s,'UNUSED_QUEUE_'+s])) as Record<ScientificStageV2,string>;
export interface AdaptiveParentCutover {
 parentCampaign:string;configurationHash:string;dispatcherFunction:any;
 launchArn:string;completionGateArn:string;executionTimeoutSeconds:number;
 upstreamRegistryRow?:unknown;
}
function decode(definition:any){
 assert.deepEqual(Object.keys(definition),['Fn::Join']);const [separator,parts]=definition['Fn::Join'];assert.equal(separator,'');assert(Array.isArray(parts));
 let intrinsics=0;const text=parts.map((p:any)=>{
  if(typeof p==='string'){assert(!p.includes(gateMarker));return p;}
  assert.deepEqual(p,gate,'unexpected workflow intrinsic');intrinsics++;return gateMarker;
 }).join('');assert.equal(intrinsics,8,'expected exact legacy admission/verification gate bindings');
 return JSON.parse(text);
}
function encode(definition:any){
 const pieces=JSON.stringify(definition).split(gateMarker);assert.equal(pieces.length,7);
 const parts:any[]=[];pieces.forEach((p,i)=>{if(i)parts.push(structuredClone(gate));parts.push(p);});
 return {'Fn::Join':['',parts]};
}
export function patchAdaptiveParentCutover(baseline:any,baselineHash:string,i:AdaptiveParentCutover){
 assert.equal(hash(baseline),baselineHash);assert.deepEqual(Object.keys(i).sort(),['completionGateArn','configurationHash','dispatcherFunction','executionTimeoutSeconds','launchArn','parentCampaign',...(Object.hasOwn(i,'upstreamRegistryRow')?['upstreamRegistryRow']:[])].sort());
 assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(i.parentCampaign)&&!/[\r\n]/.test(i.parentCampaign));assert(/^sha256:[a-f0-9]{64}$/.test(i.configurationHash)&&i.configurationHash.length===71);
 const d=i.dispatcherFunction?.Configuration,arn=d?.FunctionArn,match=typeof arn==='string'?/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-scientific-dispatcher:([1-9][0-9]{0,8})$/.exec(arn):null;
 assert(match&&!/[\r\n]/.test(arn),'actual qualified dispatcher readback required');assert.equal(d.Version,match[2]);assert.equal(d.State,'Active');assert.equal(d.LastUpdateStatus,'Successful');
 assert.equal(d.FunctionName,'adaptive-rho-dev-scientific-dispatcher');assert(!d.Environment?.Error);
 const vars=d.Environment.Variables;let pins:any,admission:any;
 if(Object.hasOwn(vars,'SCIENTIFIC_UPSTREAM_PROFILE')){
  assert.deepEqual(Object.keys(vars).sort(),['SCIENTIFIC_UPSTREAM_PROFILE','SCIENTIFIC_UPSTREAM_PROFILE_HASH']);
  const profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH),binding=readScientificUpstreamRegistryItemV2(profile,i.upstreamRegistryRow);
  assert.equal(profile.campaignId,i.parentCampaign);assert.equal(profile.configurationHash,i.configurationHash);pins=binding.dispatcher;admission=binding.launch;
 }else{assert(!Object.hasOwn(i,'upstreamRegistryRow'));pins=JSON.parse(vars.SCIENTIFIC_DISPATCHER_PINS);admission=JSON.parse(vars.SCIENTIFIC_LAUNCH_PINS);}
 assert.equal(pins.dispatcherArn,arn);assert.equal(pins.observer.campaignId,i.parentCampaign,'upstream not renewed');
 assert.equal(admission.campaignId,i.parentCampaign);assert.equal(admission.configurationHash,i.configurationHash);
 const next=structuredClone(baseline),w=next.Resources[workflowId],policy=next.Resources[policyId];
 assert.equal(w.Type,'AWS::StepFunctions::StateMachine');assert.equal(w.Properties.StateMachineName,'adaptive-rho-dev-scientific-v2');assert.equal(w.Properties.StateMachineType,'STANDARD');
 assert.equal(w.DeletionPolicy,'Retain');assert.equal(w.UpdateReplacePolicy,'Retain');assert.equal(w.Properties.LoggingConfiguration.IncludeExecutionData,false);
 assert.equal(policy.Type,'AWS::IAM::Policy');assert.deepEqual(policy.Properties.Roles,[{Ref:'ScientificV2Role0FB26769'}]);
 const before=decode(w.Properties.DefinitionString),oldArn=before.States.DispatchGeneration.Parameters.FunctionName;
 assert(new RegExp(`^arn:aws:lambda:us-east-1:${match[1]}:function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*$`).test(oldArn)&&!/[\r\n]/.test(oldArn));
 // Match the WHOLE existing graph. Cannot silently overwrite operator changes,
 // cancellation logic, retry policy, scientific dependencies or timeout bounds.
 assert.deepEqual(before,scientificObservedWorkflowDefinitionV2(queues,gateMarker,oldArn));
 const after=scientificAdaptiveWorkflowDefinitionV2(queues,gateMarker,arn,{launchArn:i.launchArn,completionGateArn:i.completionGateArn,executionTimeoutSeconds:i.executionTimeoutSeconds});
 w.Properties.DefinitionString=encode(after);
 const expected={Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:oldArn,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},
  candidates=policy.Properties.PolicyDocument.Statement.filter((s:any)=>hash(s)===hash(expected));
 assert.equal(candidates.length,1,'parent invocation policy drift');
 candidates[0].Resource=[arn,i.launchArn,i.completionGateArn];
 return {template:next,added:[],removed:[],modified:[workflowId,policyId],
  legacyExecutionAndReductionReachable:false,upstreamStages:scientificStagesV2.slice(0,4),
  needsExecutionPlaneCutoverReadback:true,needsFreshFinancialApproval:true,deployable:false,launchAuthorized:false};
}
