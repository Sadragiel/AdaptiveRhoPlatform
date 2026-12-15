/** Saved topology normalized ONLY for local tests; no real receipt or grant. */
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {scientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2,type ScientificUpstreamKindV2} from '../../lib/scientific-upstream-registry-v2.js';
export const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v)));
export function upstreamFixture(kind:ScientificUpstreamKindV2='controller'){
 const b=JSON.parse(readFileSync(resolve(__dirname,'../../../artifacts/step14b/adaptive-retained-host-release-20260917/template.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000')),
  read=(id:string,key:string)=>JSON.parse(b.Resources[id].Properties.Environment.Variables[key]),
  dispatcher=read('ScientificV2DispatcherFunction','SCIENTIFIC_DISPATCHER_PINS'),launch=read('ScientificV2ControllerFunction','SCIENTIFIC_CONTROLLER_PINS'),o=dispatcher.observer;
 const profile:ScientificUpstreamProfileV2={schemaVersion:'14B.scientific-upstream-profile.1',account:o.account,campaignId:o.campaignId,configurationHash:o.configurationHash,scopeHash:o.scopeHash,
  validator:o.pin,completion:o.completion,plan:launch.plan},profileRaw=encode(profile),profileHash=hash(profile),
  binding:ScientificUpstreamBindingV2={schemaVersion:'14B.scientific-upstream-binding.1',profileHash,dispatcher,launch},row=scientificUpstreamRegistryItemV2(profile,binding),
  arn=kind==='controller'?launch.controllerArn:kind==='observer'?o.observerPlan.functionArn:dispatcher.dispatcherArn,
  context:any={functionVersion:arn.split(':').at(-1),invokedFunctionArn:arn,getRemainingTimeInMillis:()=>30000},now=launch.deadline-1000,
  work={schema_version:'2.0.0',experiment_id:profile.campaignId,configuration_hash:profile.configurationHash,task_class:'generation',task_token:'SYNTHETIC_PRIVATE_TOKEN',dependencies:[]},
  executionArn=`arn:aws:states:us-east-1:${profile.account}:execution:adaptive-rho-dev-scientific-v2:local-fixture`,
  request={body:encode(work),stage:'generation',executionArn,parentDeadline:now+900,campaignDeadline:launch.deadline},
  event:any=kind==='controller'?{operation:'launch',index:0,request,launchExecutionArn:`arn:aws:states:us-east-1:${profile.account}:execution:adaptive-rho-dev-scientific-launch:synthetic`}:
   kind==='observer'?{request,attempt:0}:{work,executionArn,enteredTime:new Date(now*1000).toISOString()};
 return {b,profile,profileRaw,profileHash,binding,row,context,now,event};
}
