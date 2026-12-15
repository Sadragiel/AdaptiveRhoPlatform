/** Synthetic parent/grant/ECS fixture. Never a funding writer or cloud proof. */
import {finalizationFixture,signal,clock} from './adaptive-scientific.js';
import {hash,h} from './adaptive-result.js';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {inspectAdaptiveScientificSource} from '../../lib/adaptive-scientific-lineage.js';
import {inspectAdaptiveScientificExecution} from '../../lib/adaptive-scientific-finalization.js';
import {adaptiveScientificInputDigest,publishAdaptiveScientificPair,type AdaptiveCompletionBinding} from '../../lib/adaptive-scientific-completion.js';

export async function completionFixture(){
 const x=await finalizationFixture(),token='synthetic-callback-capability-not-a-real-token';
 const input=JSON.parse(x.body);delete input.callback_token_hash;input.task_token=token;const body=JSON.stringify(input);
 x.snapshot.state.attempts=[];x.snapshot.canonical=JSON.stringify({registration:x.snapshot.registration,state:x.snapshot.state});
 x.snapshot.digest=contentHash(Buffer.from(x.snapshot.canonical));
 const source=await inspectAdaptiveScientificSource(body,x.options,x.ports.parent,signal,clock);x.scope.lineageHash=source.lineageHash;
 const summary={id:x.scope.campaign,revision:x.state.Revision,active:0,starts:1,maxStarts:4,maxWorkers:1,deadline:3000,budget:10000,perStart:100,reserve:100};
 const oldInspect=x.ports.sessions.inspect;x.ports.sessions.inspect=async(...a)=>({...await oldInspect(...a),summary});
 const receipt=await inspectAdaptiveScientificExecution(body,x.options,x.scope,x.ports,signal,clock);
 const binding:AdaptiveCompletionBinding={schemaVersion:'14B.adaptive-parent-binding.1',parentCampaign:input.experiment_id,configurationHash:input.configuration_hash,
  parentDigest:x.snapshot.digest,parentRevision:x.snapshot.revision,adaptiveCampaign:x.scope.campaign,grantHash:h('c'),initialSessionHash:x.scope.initialSessionHash,
  lineageHash:x.scope.lineageHash,runtimeHash:hash(x.scope.runtime),runtimeInventoryHash:x.scope.runtimeInventoryHash,validatorSourceHash:x.scope.validatorSourceHash,
  inputDigest:adaptiveScientificInputDigest(body),workflowExecutionArn:'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:synthetic-completion',
  producerImageDigest:h('a'),deadline:3000,executionEnvironment:'local-simulation'};
 const bindingRaw=JSON.stringify(binding),objects=new Map<string,Buffer>(),writes:string[]=[];
 const publication={guard:async()=>{},putIfAbsent:async(key:string,bytes:Uint8Array)=>{
  const ref=JSON.stringify([key,'v1']);if(objects.has(ref))throw Error('already exists');objects.set(ref,Buffer.from(bytes));writes.push(key);return 'v1';},
  read:async(key:string,version:string)=>{const bytes=objects.get(JSON.stringify([key,version]));if(!bytes)throw Error('no version');return Buffer.from(bytes);}};
 const pair=await publishAdaptiveScientificPair(body,receipt,bindingRaw,publication,signal);
 const pk=`SCIENTIFIC_CAMPAIGN#${binding.parentCampaign}`,ak=`ADAPTIVE_CAMPAIGN#${binding.adaptiveCampaign}`;
 const row=(pk:string,sk:string,version:string,value:any,extra:any={})=>({pk,sk,version,canonical:JSON.stringify(value),digest:hash(value),...extra});
 const rows:any[]=[row(pk,'STATE','14B.campaign-store.2',JSON.parse(x.snapshot.canonical),{revision:x.snapshot.revision}),
  row(pk,'ADAPTIVE_BINDING',binding.schemaVersion,binding,{enabled:true}),
  row(pk,'WORKFLOW','14B.scientific-workflow.2',{campaignId:binding.parentCampaign,configurationHash:binding.configurationHash,executionArn:binding.workflowExecutionArn}),
  row(ak,'SESSION','14B.adaptive-store.1',x.state,{revision:summary.revision,initial_digest:binding.initialSessionHash,grant_hash:binding.grantHash}),
  {pk:ak,sk:'GRANT',grant_hash:binding.grantHash,initial_session_hash:binding.initialSessionHash,funded:true,cancelled:false,maximum_micro_usd:summary.budget,
   per_start_micro_usd:summary.perStart,maximum_starts:summary.maxStarts,maximum_workers:summary.maxWorkers,deadline:binding.deadline,runtime_hash:binding.runtimeHash,parent_binding_hash:hash(binding)},
  {pk:`ADMISSION#${binding.parentCampaign}`,sk:'STATE',kind:'SCIENTIFIC_CAMPAIGN_V2',registration_hash:hash(x.snapshot.registration)},
  {pk:'MONTH#synthetic',sk:'EXECUTION_RESERVATIONS',reserved_micro_usd:12345},{pk:'EXECUTION_GLOBAL',sk:'CAPACITY',active:0}];
 for(const ref of x.refs)rows.push(row(pk,`STAGE_RESULT#${ref.stage}`,'14B.stage-result.2',{artifact:ref,inputDigest:h('1'),validatorHash:h('2')},{artifact_canonical:JSON.stringify(ref)}));
 const ports={parent:x.ports.parent.campaign,sessions:x.ports.sessions,read:publication.read};
 return {x,body,token,receipt,binding,bindingRaw,pair,objects,publication,writes,rows,ports,pk,ak,summary};
}
