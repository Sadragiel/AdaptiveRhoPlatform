/** Offline least-capability projection. The original upstream profile gives
 * only four stages. The guarded pilot profile binds all six to an exact plan. */
import assert from 'node:assert/strict';
import {scientificLaunchPoliciesV2} from './scientific-launch-resources-v2.js';
import {repairedScientificObservationPoliciesV2} from './scientific-observation-policies-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {assertScientificPilotTimingMatchV2} from './scientific-pilot-timing-v2.js';
import {scientificUpstreamRegistryItemV2,scientificUpstreamStages,type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2} from './scientific-upstream-registry-v2.js';
export function scientificUpstreamPoliciesV2(profile:ScientificUpstreamProfileV2,binding:ScientificUpstreamBindingV2,plan:LaunchPlanV2){
 const pilot=profile.schemaVersion==='14B.scientific-upstream-profile.2';
 if(pilot)assertScientificPilotTimingMatchV2(profile.pilotTiming,plan.pilotTiming,profile.campaignId,profile.configurationHash);
 const row=scientificUpstreamRegistryItemV2(profile,binding),launch=scientificLaunchPoliciesV2(binding.launch,plan),observation=repairedScientificObservationPoliciesV2(binding.dispatcher),
  account=profile.account,bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1/`,region={'aws:RequestedRegion':'us-east-1'},
  stages=pilot?scientificStagesV2:scientificUpstreamStages,allowedSettings=new Set(stages.flatMap(s=>plan.stages[s].settings.map(v=>bucket+v.key))),
  prefixes=stages.map(s=>bucket+scientificWorkKeyV2(profile.campaignId,profile.configurationHash,s)),
  policy=(Statement:any[])=>({Version:'2012-10-17',Statement}),
  registryRead={Sid:'ReadSealedUpstreamRouting',Effect:'Allow',Action:['dynamodb:GetItem'],Resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,
   Condition:{StringEquals:region,Null:{'dynamodb:LeadingKeys':'false'},'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':[row.pk]}}};
 const controller=structuredClone(launch.controller) as any;
 controller.Statement=controller.Statement.filter((s:any)=>{
  if(s.Action.includes('s3:PutObject'))return pilot; // only the bound execution collector's prefix
  if(s.Action.length===1&&s.Action[0]==='s3:GetObjectVersion'&&s.Resource!==bucket+profile.plan.key)return allowedSettings.has(s.Resource);
  return true;
 });
 for(const s of controller.Statement){
  if(s.Action.includes('ecs:RunTask'))s.Resource=stages.map(k=>plan.stages[k].taskDefinition);
  if(s.Action.includes('iam:PassRole'))s.Resource=[`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-image-pull-v2`,...stages.map(k=>`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${k}-v2`)];
  if(s.Action.includes('s3:GetObject'))s.Resource=prefixes.flatMap(p=>[p+'/manifest.json',p+'/objects/*']);
  const keys=s.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys'];
  if(keys)s.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=keys.filter((k:string)=>!k.startsWith('SCIENTIFIC_WORKER_CLAIM#')||stages.some(stage=>k===`SCIENTIFIC_WORKER_CLAIM#${profile.campaignId}#${stage}`));
 }
 controller.Statement.push(structuredClone(registryRead));
 const dispatcher=policy([...structuredClone(observation.dispatcher.Statement),...structuredClone(launch.dispatcherAddition.Statement),structuredClone(registryRead)]),
  observer=policy([...structuredClone(observation.observer.Statement),structuredClone(registryRead)]);
 for(const s of dispatcher.Statement)if(s.Action.includes('sqs:SendMessage'))s.Resource=stages.map(k=>`arn:aws:sqs:us-east-1:${account}:adaptive-rho-dev-scientific-v2-${k}`);
 for(const s of observer.Statement)if(s.Action.includes('s3:GetObject'))s.Resource=prefixes.map(p=>p+'/manifest.json');
 const controllerParts=[policy([]),policy([])];
 for(const s of controller.Statement){const index=JSON.stringify(controllerParts[0]).length<=JSON.stringify(controllerParts[1]).length?0:1;controllerParts[index].Statement.push(s);}
 assert(controllerParts.every(p=>JSON.stringify(p).length<=6144),'controller managed policy limit exceeded');
 for(const p of [dispatcher,observer])assert(JSON.stringify(p).length<=10240,'inline role limit exceeded');
 // This is not attached automatically and is NOT runtime authority. A reviewed
 // operator must use an atomic conditional PutItem and preserve the first row.
 const registration=policy([{...structuredClone(registryRead),Sid:'SealOneUpstreamRoutingBinding',Action:['dynamodb:GetItem','dynamodb:PutItem']}]);
 return{controller,controllerParts,dispatcher,observer,launchWorkflow:launch.launchWorkflow,observerWorkflow:observation.observerWorkflow,
  parentDispatcherInvoke:observation.parentDispatcherInvoke,registration,
  caveats:['LeadingKeys scopes a partition, not the BINDING sort key; the application validates the complete immutable row.',
   'Conditional PutItem prevents overwrite only when enforced by the registrar; IAM cannot alone guarantee write-once.',
   'Routing registration grants no funding or launch approval. Existing launch/observer/validator grants remain mandatory.',
   'Legacy six-stage cost reservations are intentionally not reduced by this permissions projection.'],launchAuthorized:false,deployable:false};
}
