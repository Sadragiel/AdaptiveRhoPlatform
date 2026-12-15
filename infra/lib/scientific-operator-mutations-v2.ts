import {StartExecutionCommand,type SFNClient} from '@aws-sdk/client-sfn';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {fundLaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2,type ScientificOperatorPhaseV2} from './scientific-operator-sequence-v2.js';

/** Dependency-injected write adapter. NOT a CLI, approval gate or automatic
 * startup. Only use behind the sequence's explicit approval, reviewed concrete
 * preflight and persistent journal. Import/construction makes no API calls.
 * The store seam is for offline tests; production must use the default store. */
export function scientificOperatorMutationsV2(clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient},signal:AbortSignal,
 clock=()=>Math.floor(Date.now()/1000),seams?:{store:Pick<ScientificCampaignStoreV2,'register'|'fundValidatorGrant'>;fundLaunch:typeof fundLaunchAdmissionV2},
 beforeWrite:(phase:ScientificOperatorPhaseV2)=>void=()=>{}){
 const store=seams?.store??new ScientificCampaignStoreV2(clients.ddb,'adaptive-rho-dev-control-metadata',clock);
 const fund=seams?.fundLaunch??fundLaunchAdmissionV2;
 return async(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2)=>{
  signal.throwIfAborted();
  for(const c of [clients.ddb,clients.sfn])if(await c.config.region()!=='us-east-1'||await c.config.maxAttempts()!==1)throw Error('operator requires regional no-retry clients');
  const reviewed=inspectScientificOperatorPlanV2(plan,clock()),b=reviewed.plan.budget,g=b.launch;
  beforeWrite(phase);
  switch(phase){
   case 'register':await store.register(g.campaignId,g.configurationHash,b.envelope,b.rates,g.deadline);break;
   case 'fund-validator-observer':await store.fundValidatorGrant(g.campaignId,g.configurationHash,b.validator,{plan:g.observerPlan,remainingServicesMicroUsd:b.remainingServicesMicroUsd});break;
   case 'fund-launch':await fund(clients.ddb,store as ScientificCampaignStoreV2,g,signal,clock);break;
   case 'start-parent':{
    const r=await clients.sfn.send(new StartExecutionCommand({stateMachineArn:reviewed.stateMachineArn,name:reviewed.plan.executionName,input:reviewed.input}),{abortSignal:signal});
    if(r.executionArn!==reviewed.executionArn)throw Error('unconfirmed parent execution ARN');break;
   }
   default:throw Error('invalid operator mutation phase');
  }
  signal.throwIfAborted();
 };
}
