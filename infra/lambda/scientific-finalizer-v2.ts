import type {Context} from 'aws-lambda';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {loadFinalizerGrantV2} from '../lib/scientific-finalizer-grant-v2.js';
import {createScientificFinalizerRuntimeV2} from '../lib/scientific-finalizer-runtime-v2.js';

/** Deployment-owned pins omit grantHash and own version: both are bound to the
 * funded control record and qualified invocation context. Never log the event. */
export async function handler(event:unknown,context:Context){
 let raw:DynamoDBClient|undefined;
 let runtime:ReturnType<typeof createScientificFinalizerRuntimeV2>|undefined;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const abort=new AbortController();
 try {
  const encoded=process.env.SCIENTIFIC_FINALIZER_PINS;
  if(!encoded||Buffer.byteLength(encoded)>4096)throw new Error('missing immutable host pins');
  const host=JSON.parse(encoded);
  const keys=['campaignId','configurationHash','pin','scopeHash'];
  if(!host||Object.keys(host).length!==keys.length||keys.some(k=>!Object.hasOwn(host,k))
   ||!host.pin||Object.keys(host.pin).sort().join(',')!=='codeHash,functionArn')throw new Error('invalid host pins');
  const remaining=context.getRemainingTimeInMillis();
  if(!Number.isSafeInteger(remaining)||remaining<=15000)throw new Error('insufficient host time');
  timer=setTimeout(()=>abort.abort(),remaining-5000);
  raw=new DynamoDBClient({region:'us-east-1',maxAttempts:1,
   requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
  const doc=DynamoDBDocumentClient.from(raw),table='adaptive-rho-dev-control-metadata';
  const config=await loadFinalizerGrantV2(doc,table,new ScientificCampaignStoreV2(doc,table),host,
   context.invokedFunctionArn,abort.signal);
  abort.signal.throwIfAborted();
  runtime=createScientificFinalizerRuntimeV2(config);
  return await runtime.handler(event,context);
 } catch {
  throw new Error('scientific finalization failed; inspect durable state before recovery');
 } finally {
  if(timer)clearTimeout(timer);abort.abort();runtime?.close();raw?.destroy();
 }
}
