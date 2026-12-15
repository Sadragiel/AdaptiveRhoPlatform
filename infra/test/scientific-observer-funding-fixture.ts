import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import type {ObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
/** Capture the actual joint writer output; synthetic rates, no AWS calls. */
export async function observerFundingFixture(snapshot:any,campaignId:string,plan:ObserverBudgetV2,available=200000,remainder=40000) {
 const rows=new Map<string,any>();
 const client:any={config:{maxAttempts:async()=>1},send:async(c:any)=>{
  for(const item of c.input.TransactItems)if(item.Put)rows.set(item.Put.Item.pk,item.Put.Item);
 }};
 snapshot.registration.envelope.overheadMicroUsd=available+remainder+60000;
 const store=new ScientificCampaignStoreV2(client,'adaptive-rho-dev-control-metadata',()=>100);
 store.inspect=async()=>structuredClone(snapshot);
 await store.fundValidatorGrant(campaignId,snapshot.registration.configurationHash,{
  functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:snapshot.digest,scopeHash:snapshot.digest,
  memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,
  microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:available+remainder,
  finalizer:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:2',memoryMiB:512,timeoutSeconds:120,
   billedInitAllowanceSeconds:30,maxInvocations:12,workerWindowSeconds:630,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}
 },{plan,remainingServicesMicroUsd:remainder});
 return rows;
}
