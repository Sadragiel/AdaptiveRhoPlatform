import type {Context} from 'aws-lambda';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {createObserverResolverV2} from './scientific-observer-resolver-v2.js';
import {loadObserverGrantV2} from './scientific-observer-grant-v2.js';
import {makeScientificObserverV2,type ObserverRequestV2} from './scientific-observer-handler-v2.js';
import {createScientificCompletionRuntimeV2,type CompletionRuntimeConfigV2} from './scientific-completion-runtime-v2.js';
import {allocateObserverBudgetV2,type ObserverBudgetV2} from './scientific-observer-budget-v2.js';
import type {ValidatorPinV2} from './scientific-validator-invocation-v2.js';
import {scientificCompletionPinsV2,type ScientificCompletionPinsV2} from './scientific-completion-pins-v2.js';

export interface ObserverHostPinsV2 {
 account:string;campaignId:string;configurationHash:string;pin:ValidatorPinV2;scopeHash:string;
 observerPlan:ObserverBudgetV2;availableMicroUsd:number;
 completion?:ScientificCompletionPinsV2;
}
const failure='scientific observation unconfirmed; reconcile before retry';
/** Deployment environment only; never obtain routing/rates from invocation input. */
export function parseObserverHostPinsV2(encoded:string|undefined):ObserverHostPinsV2 {
 try {
  if(!encoded||Buffer.byteLength(encoded)>4096)throw Error('pins');
  const p=JSON.parse(encoded);
  const exact=(v:any,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)
   &&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  if(!exact(p,['account','campaignId','configurationHash','pin','scopeHash','observerPlan','availableMicroUsd',...(Object.hasOwn(p??{},'completion')?['completion']:[])])
   ||!exact(p.pin,['functionArn','codeHash'])
   ||!exact(p.observerPlan,['functionArn','workflowVersionArn','memoryMiB','timeoutSeconds','billedInitAllowanceSeconds',
    'rateId','rateValidUntil','microUsdPerGiBSecond','microUsdPerRequest','microUsdPerTransition'])
   ||!/^[0-9]{12}$/.test(p.account)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.campaignId)
   ||![p.configurationHash,p.scopeHash,p.pin.codeHash].every(h=>typeof h==='string'&&/^sha256:[a-f0-9]{64}$/.test(h))
   ||!new RegExp(`^arn:aws:lambda:us-east-1:${p.account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]*$`).test(p.pin.functionArn)
   ||p.observerPlan.functionArn.split(':')[4]!==p.account)throw Error('pins');
  // Pure bounds/identity validation; actual campaign deadline is checked on read.
  allocateObserverBudgetV2(p.observerPlan,p.availableMicroUsd,1);
  if(Object.hasOwn(p,'completion')){
   if(!p.completion)throw Error('missing completion pins');
   scientificCompletionPinsV2(p.account,p.completion);
  }
  return p;
 }catch{throw Error('invalid immutable scientific observer pins');}
}
interface HostServices {
 funding(signal:AbortSignal):Promise<{validatorGrantHash:string}>;
 resolve(request:ObserverRequestV2,signal:AbortSignal):Promise<CompletionRuntimeConfigV2>;
 close():void;
}
function services(p:ObserverHostPinsV2):HostServices {
 const raw=new DynamoDBClient({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const doc=DynamoDBDocumentClient.from(raw),store=new ScientificCampaignStoreV2(doc,'adaptive-rho-dev-control-metadata');
 return {funding:signal=>loadObserverGrantV2(doc,store,{campaignId:p.campaignId,configurationHash:p.configurationHash,
  plan:p.observerPlan,availableMicroUsd:p.availableMicroUsd},signal),
  resolve:createObserverResolverV2(doc,store,p),close:()=>raw.destroy()};
}
/** One request, bounded handler timer, independently funded and pinned routing.
 * No resources at construction. Clients are closed even on lookup/SDK failure.
 * The IAM/workflow single-use gate is still required to bound invocation costs. */
export function makeScientificObserverHostV2(pins:ObserverHostPinsV2,
 createServices:(p:ObserverHostPinsV2)=>HostServices=services,
 createRuntime:typeof createScientificCompletionRuntimeV2=createScientificCompletionRuntimeV2) {
 const host=parseObserverHostPinsV2(JSON.stringify(pins));
 return async(event:unknown,context:Context)=>{
  let bound:HostServices|undefined;
  try {
   if(context.invokedFunctionArn!==host.observerPlan.functionArn)throw Error('observer version mismatch');
   return await makeScientificObserverV2(async(request,signal)=>{
    bound=createServices(structuredClone(host));
    const funding=await bound.funding(signal);signal.throwIfAborted();
    const config=await bound.resolve(request,signal);signal.throwIfAborted();
    if(config.grantHash!==funding.validatorGrantHash)throw Error('linked funding mismatch');
    return config;
   },createRuntime)(event,context);
  }catch{throw Error(failure);}
  finally{bound?.close();}
 };
}
