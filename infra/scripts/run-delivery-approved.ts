import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ECSClient} from '@aws-sdk/client-ecs';
import {S3Client} from '@aws-sdk/client-s3';
import {SFNClient} from '@aws-sdk/client-sfn';
import {ArtifactTransport} from '../lib/cloud-worker-transports.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseScientificBundle} from '../lib/scientific-worker.js';
import {estimateEnvelope} from '../lib/execution-envelope.js';
import {probePlanHash} from '../lib/delivery-probe.js';
import {DurableAdmission} from '../lib/durable-execution.js';
import {submitExecution} from '../lib/execution-submission.js';
import {DeliveryRunJournal} from './support/delivery-run-record.js';
import {DeliveryInvocationIntent} from './support/delivery-intent.js';
import {submitDeliveryOnce} from './support/delivery-submit.js';
import {readDeliveryLaunchEvidence} from './support/delivery-live-preflight.js';
import {deliveryCliRunner} from './support/delivery-cli.js';
import {DeliverySnapshotAws} from './support/delivery-snapshot.js';
import {cleanupDeliveryAws} from './support/delivery-cleanup-aws.js';
import {monitorDeliverySession} from './support/delivery-session.js';
/** Fixed test only. A separately approved local record is REQUIRED for execution.
 * This entry point never manufactures that approval, deploys or changes IAM.
 */
async function main(){
  assert.equal(process.argv.length,3);const mode=process.argv[2];
  assert.ok(['--dry-run','--execute-approved-delivery'].includes(mode));
  const dir=resolve(__dirname,'../../artifacts/step14b/step14b-delivery-20260911-89d5d0e8');
  const bytes=await readFile(join(dir,'packet.json')),hash=contentHash(bytes);
  assert.equal(hash,'sha256:a922f9dad8ca6dd8a466957656c5a119efa39ba06bdf6794d687561e20d3b966');
  const p=JSON.parse(bytes.toString()),input=await readFile(join(dir,'scientific-input.json'));
  assert.equal(contentHash(input),p.input_sha256);assert.equal(input.length,p.input_bytes);
  assert.equal(probePlanHash(p.probe_plan),p.probe_plan_hash);assert.equal(p.expected_task_revision,7);
  assert.equal(p.work.experimentId,p.probe_plan.experimentId);assert.equal(p.envelope.imageDigest,p.probe_plan.imageDigest);
  const parsed=parseScientificBundle(input,p.work,p.baseline_code_revision),clock=()=>Math.floor(Date.now()/1000);
  const estimate=estimateEnvelope(p.envelope,p.rates,clock());assert.deepEqual(estimate,p.estimate);
  assert.equal(estimate.reservedMicroUsd,115120);
  if(mode==='--dry-run'){console.log(JSON.stringify({mode,experiment:p.work.experimentId,aws_calls:false,
    approval_required:true,launch_window_open:clock()+900<=p.probe_plan.expiresAt,reserved_micro_usd:estimate.reservedMicroUsd}));return;}
  // This file must be produced only after explicit user approval of exact test,
  // financial headroom, three sends, two workers and scoped emergency cleanup.
  const approved=JSON.parse(await readFile(join(dir,'delivery-live-approval.json'),'utf8'));
  assert.deepEqual(Object.keys(approved).sort(),['cleanupExperimentId','expiresAt','maximumMonthlySpendMicroUsd',
    'maximumReservedMicroUsd','packetHash','planHash','schema_version']);
  assert.equal(approved.schema_version,'14B.delivery-approval.1');assert.equal(approved.planHash,p.probe_plan_hash);
  assert.equal(approved.packetHash,hash);assert.equal(approved.cleanupExperimentId,p.work.experimentId);
  assert.equal(approved.maximumReservedMicroUsd,115120);assert.equal(approved.maximumMonthlySpendMicroUsd,15000000);
  assert.ok(clock()<approved.expiresAt&&approved.expiresAt<=p.probe_plan.expiresAt&&clock()+900<=p.probe_plan.expiresAt);
  assert.equal(process.env.AWS_PROFILE,'adaptive-rho-deploy');const account=process.env.ADAPTIVE_RHO_ACCOUNT_ID;
  assert.match(account??'',/^[0-9]{12}$/);
  const helperApproval={accountId:account!,planHash:p.probe_plan_hash,codeSha256:'1U6/sh5R/Pnow7+ZUSvY/RakJgZEze776YRdoiUXuBo='};
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}};
  const ddb=new DynamoDBClient(options),ecs=new ECSClient(options),s3=new S3Client(options),sfn=new SFNClient(options);
  try{
    const doc=DynamoDBDocumentClient.from(ddb),artifacts=new ArtifactTransport(s3,`adaptive-rho-dev-artifacts-${account}-us-east-1`);
    const clusterArn=`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`;
    const journal=new DeliveryRunJournal(dir,p.probe_plan,hash,estimate.reservedMicroUsd);
    const record=await submitDeliveryOnce(p.probe_plan,hash,estimate.reservedMicroUsd,journal,approved,
      ()=>readDeliveryLaunchEvidence(p.probe_plan,helperApproval,p.envelope,p.rates,deliveryCliRunner,clock),
      async r=>{await submitExecution({work:p.work,envelope:p.envelope,rates:p.rates,month:r.month,deadline:r.deadline,clusterArn},
        input,p.baseline_code_revision,r.created_at,new DurableAdmission(doc),artifacts,sfn);},clock);
    console.log(JSON.stringify({submitted:true,experiment:p.work.experimentId,deadline:record.deadline}));
    const snapshot=new DeliverySnapshotAws({plan:p.probe_plan,accountId:account!,envelopeHash:estimate.envelopeHash,
      reservedMicroUsd:record.reserved_micro_usd,month:record.month,deadline:record.deadline,
      monthlyReservedMicroUsd:record.expected_monthly_reserved_micro_usd},doc,ecs,sfn,clock);
    const outcome=await monitorDeliverySession({snapshot,intent:new DeliveryInvocationIntent(dir,p.probe_plan),
      readArtifact:(work,ref)=>artifacts.get(work,ref),cli:deliveryCliRunner,
      async cleanup(){await cleanupDeliveryAws({experimentId:p.work.experimentId,configurationHash:p.work.configurationHash,
        envelopeHash:estimate.envelopeHash,clusterArn,taskDefinitionArn:snapshot.taskDefinitionArn},
        async()=> (await snapshot.read()).cleanupView,doc,ecs,sfn,clock,approved.cleanupExperimentId);},
      sleep:()=>sleep(5000),report(s){console.log(JSON.stringify({status:s.status,starts:s.starts,active:s.active,
        global_active:s.globalActive,all_tasks_stopped:s.allTasksStopped,
        receipts:s.receipts.length,observed_delivery_hashes:s.observedHashes.length,artifact_verified:s.artifactVerified}));}
    },{work:p.work,imageDigest:p.envelope.imageDigest,inputSha256:p.input_sha256,codeRevision:p.baseline_code_revision,
      contextSha256:parsed.bundle.context.sha256,policySha256:parsed.bundle.policy.sha256,expectedDiscreteLog:p.workload.expected_discrete_log},
    clock,{resume:false,cleanupApproved:true,helperApproval});
    console.log(JSON.stringify({outcome}));if(outcome!=='passed')process.exitCode=2;
  }finally{ddb.destroy();ecs.destroy();s3.destroy();sfn.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({failed:true,errorType:e.name,
  deniedAction:typeof e.message==='string'?e.message.match(/not authorized to perform: ([a-z0-9-]+:[A-Za-z0-9]+)/)?.[1]:undefined,
  requestId:e.$metadata?.requestId,httpStatus:e.$metadata?.httpStatusCode,
  instruction:'Never repeat execute after uncertainty. Preserve run/invoke journals and use read-only resume.'}));process.exitCode=1;});
