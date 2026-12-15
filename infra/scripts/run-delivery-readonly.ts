import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ECSClient } from '@aws-sdk/client-ecs';
import { SFNClient } from '@aws-sdk/client-sfn';
import { S3Client } from '@aws-sdk/client-s3';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { probePlanHash } from '../lib/delivery-probe.js';
import { DeliverySnapshotAws } from './support/delivery-snapshot.js';
import { DeliveryInvocationIntent } from './support/delivery-intent.js';
import { DeliveryRunJournal } from './support/delivery-run-record.js';
import { monitorDeliverySession } from './support/delivery-session.js';
import { deliveryCliRunner } from './support/delivery-cli.js';
// This entry point CANNOT submit, invoke, or clean up. A run intent must have
// been persisted by the separately approved submitter. Missing intent is a stop.
async function main() {
  assert.deepEqual(process.argv.slice(2).length,1);
  const mode=process.argv[2];assert.ok(['--dry-run','--resume-read-only'].includes(mode));
  const dir=resolve(__dirname,'../../artifacts/step14b/step14b-delivery-20260911-7b608530');
  const packetBytes=await readFile(join(dir,'packet.json')),hash=contentHash(packetBytes);
  assert.equal(hash,'sha256:779e5db0bf6b41650c3e34fdefb17d3ef4c85edc53ab8dde9b42ee2d3dffeae5');
  const p=JSON.parse(packetBytes.toString()),input=await readFile(join(dir,'scientific-input.json'));
  assert.equal(contentHash(input),p.input_sha256);assert.equal(input.length,p.input_bytes);
  assert.equal(probePlanHash(p.probe_plan),p.probe_plan_hash);assert.equal(p.expected_task_revision,7);
  const parsed=parseScientificBundle(input,p.work,p.baseline_code_revision);
  assert.equal(p.work.experimentId,p.probe_plan.experimentId);assert.equal(p.estimate.reservedMicroUsd,115120);
  if(mode==='--dry-run'){
    console.log(JSON.stringify({mode,experiment:p.work.experimentId,packet_sha256:hash,
      proposal_expired:Math.floor(Date.now()/1000)>=p.probe_plan.expiresAt,aws_calls:false,
      submission:false,invocation:false,cleanup:false}));return;
  }
  const record=await new DeliveryRunJournal(dir,p.probe_plan,hash,p.estimate.reservedMicroUsd).read();
  assert.equal(process.env.AWS_PROFILE,'adaptive-rho-deploy');
  const account=process.env.ADAPTIVE_RHO_ACCOUNT_ID;assert.match(account??'',/^[0-9]{12}$/);
  const identity=JSON.parse(await deliveryCliRunner(['sts','get-caller-identity','--profile','adaptive-rho-deploy','--output','json']));
  assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}};
  const ddb=new DynamoDBClient(options),ecs=new ECSClient(options),sfn=new SFNClient(options),s3=new S3Client(options);
  try{
    const snapshot=new DeliverySnapshotAws({plan:p.probe_plan,accountId:account!,envelopeHash:p.estimate.envelopeHash,
      reservedMicroUsd:record.reserved_micro_usd,month:record.month,deadline:record.deadline,
      monthlyReservedMicroUsd:record.expected_monthly_reserved_micro_usd},DynamoDBDocumentClient.from(ddb),ecs,sfn,()=>Math.floor(Date.now()/1000));
    const transport=new ArtifactTransport(s3,`adaptive-rho-dev-artifacts-${account}-us-east-1`);
    const outcome=await monitorDeliverySession({snapshot,intent:new DeliveryInvocationIntent(dir,p.probe_plan),
      readArtifact:(work,ref)=>transport.get(work,ref),cli:deliveryCliRunner,
      async cleanup(){throw new Error('Read-only mode prohibits cleanup');},sleep:()=>sleep(5000),
      report(s){console.log(JSON.stringify({status:s.status,starts:s.starts,active:s.active,
        global_active:s.globalActive,all_tasks_stopped:s.allTasksStopped,artifacts_verified:s.artifactVerified,
        receipts:s.receipts.length,observed_delivery_hashes:s.observedHashes.length}));}
    },{work:p.work,imageDigest:p.envelope.imageDigest,inputSha256:p.input_sha256,codeRevision:p.baseline_code_revision,
      contextSha256:parsed.bundle.context.sha256,policySha256:parsed.bundle.policy.sha256,
      expectedDiscreteLog:p.workload.expected_discrete_log},()=>Math.floor(Date.now()/1000),{resume:true,cleanupApproved:false});
    console.log(JSON.stringify({outcome,read_only:true}));if(outcome!=='passed')process.exitCode=2;
  }finally{ddb.destroy();ecs.destroy();sfn.destroy();s3.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({failed:true,errorType:e.name,
  instruction:'Read-only observation stopped; never submit or invoke as a retry.'}));process.exitCode=1;});
