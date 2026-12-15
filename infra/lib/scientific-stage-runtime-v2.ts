import type {ECSClient} from '@aws-sdk/client-ecs';
import type {S3Client} from '@aws-sdk/client-s3';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';
import {ScientificInputS3V2} from './scientific-input-s3-v2.js';
import {DurableAdmission} from './durable-execution.js';
import {launchScientificAttemptV2} from './scientific-launch-v2.js';
import type {ScientificLaunchHostV2} from './scientific-launch-request-v2.js';
import {controlScientificStageAttemptV2,type StageControllerPlanV2} from './scientific-stage-controller-v2.js';

type Store=Pick<ScientificCampaignStoreV2,'inspectWorkflow'|'reserveInputs'|'bindDispatch'|'inspectDispatch'|'inspect'|'claimLaunch'|'inspectLaunch'|'attach'>;
interface Clients {ddb:DynamoDBDocumentClient;s3:S3Client;ecs:ECSClient;}
/** Real adapters, no client creation at import, ingress, grants or registration.
 * Caller owns clients and their finite transport timeouts/lifetime. Store seams
 * below are for local tests; cloud host must use the default real store/health.
 */
export async function runScientificStageRuntimeV2(clients:Clients,body:string,plan:StageControllerPlanV2,
 host:ScientificLaunchHostV2,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000),
 seams?:{store:Store;health:(now:number)=>Promise<void>}) {
 const p=structuredClone(plan),network=structuredClone(host);
 signal.throwIfAborted();
 for(const client of [clients.ddb,clients.s3,clients.ecs]) {
  if(await client.config.region()!=='us-east-1'||await client.config.maxAttempts()!==1)throw Error('stage runtime requires bounded regional clients');
 }
 const store=seams?.store??new ScientificCampaignStoreV2(clients.ddb,'adaptive-rho-dev-control-metadata',clock);
 const admission=new DurableAdmission(clients.ddb);
 const health=seams?.health??((now:number)=>admission.requireHealthyWatchdog(now));
 const account=p.dispatch.cluster.split(':')[4];
 const input=new ScientificInputS3V2(clients.s3,`adaptive-rho-dev-artifacts-${account}-us-east-1`,body,p.stage,p.dispatch,signal);
 const read=input.read.bind(input);
 return controlScientificStageAttemptV2(body,p,{
  inspectWorkflow:(id,hash,execution)=>store.inspectWorkflow(id,hash,execution),
  reserveInputs:async(b,s,a)=>{
   // Corrupt/missing settings and unhealthy watchdog must fail before reservation.
   await health(clock());signal.throwIfAborted();await read(p.dispatch.settings.key,p.dispatch.settings.version_id);
   signal.throwIfAborted();return store.reserveInputs(b,s,a,read);
  },
  bindDispatch:(b,s,a,d)=>store.bindDispatch(b,s,a,d,read),
  launch:(b,q,abort)=>launchScientificAttemptV2(clients.ecs,store,b,q.stage,q.attempt,q.executionArn,q.launchToken,network,health,abort,clock,q.requirePilotEntrypoint)
 },signal,clock);
}
