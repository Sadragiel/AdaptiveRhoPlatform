import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { ECSClient, DescribeTaskDefinitionCommand } from '@aws-sdk/client-ecs';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission, Admission } from '../lib/durable-execution.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { readyTestSpecHash } from '../lib/ready-interruption-hook.js';
import { InterruptionReadiness } from '../lib/interruption-readiness.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { submitExecution } from '../lib/execution-submission.js';
import { ReadyInterruptionAws } from './support/ready-interruption-aws.js';
import { interruptReadyOnce, readySpecHash, validateReadyScope } from './support/ready-interruption-guard.js';
import { readReadySigterm } from './support/ready-interruption-logs.js';
import { monitorReady } from './support/ready-monitor.js';
import { interruptionOutcome } from './support/interruption-outcome.js';

// One immutable test only. No AWS client creation or calls in dry-run mode.
async function main() {
  const mode=process.argv[2];assert.equal(process.argv.length,3);
  assert.ok(['--dry-run','--execute-approved-ready-smoke','--resume-approved-ready-monitor'].includes(mode));
  const execute=mode==='--execute-approved-ready-smoke',resume=mode==='--resume-approved-ready-monitor';
  const dir=resolve(__dirname,'../../artifacts/step14b/ready-packet-20260911');
  const packetBytes=readFileSync(resolve(dir,'packet.json'));
  assert.equal(contentHash(packetBytes),'sha256:ec9747b9893049661dd6e88b3e45efe0cc3405f37389ed3bb3554f5a25373712');
  const packet=JSON.parse(packetBytes.toString()),input=readFileSync(resolve(dir,'scientific-input.json'));
  assert.equal(packet.schema_version,'14B.ready.1');assert.equal(packet.expected_task_revision,6);
  assert.equal(packet.expected_task_family,'adaptive-rho-dev-worker');
  assert.equal(contentHash(input),'sha256:971256bdc5931f6a310701effab7d3eb8ce4619c7244e48f879c2700dbb479a3');
  assert.equal(packet.input_sha256,contentHash(input));assert.equal(packet.work.taskClass,'execution');
  assert.equal(packet.baseline_code_revision,'6d7b466af25e52d419254740b9fa75e9983b02d9');
  assert.equal(packet.worker_dll_sha256,'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18');
  assert.equal(readyTestSpecHash(packet.ready_spec),readySpecHash);assert.equal(packet.ready_spec_sha256,readySpecHash);
  assert.deepEqual(packet.work,packet.ready_spec.work);
  parseScientificBundle(input,packet.work,packet.baseline_code_revision);
  const clock=()=>Math.floor(Date.now()/1000),now=clock(),estimate=estimateEnvelope(packet.envelope,packet.rates,now);
  assert.equal(estimate.envelopeHash,'d77fbec937a3163f254db08bf7c21a0cd52673bd9c4dbf458c8a126a8c835bb5');
  assert.deepEqual(packet.estimate,estimate);assert.equal(estimate.reservedMicroUsd,122680);
  const month=new Date(now*1000).toISOString().slice(0,7);assert.equal(month,'2026-09');
  assert.equal(new Date((now+900)*1000).toISOString().slice(0,7),month);
  const account=mode==='--dry-run'?'000000000000':process.env.ADAPTIVE_RHO_ACCOUNT_ID;
  assert.match(account??'',/^[0-9]{12}$/);
  const scope={experimentId:packet.work.experimentId,configurationHash:packet.work.configurationHash,
    imageDigest:packet.envelope.imageDigest,envelopeHash:estimate.envelopeHash,
    clusterArn:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
    taskDefinitionArn:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:6`};
  validateReadyScope(scope);
  console.log(JSON.stringify({mode,experiment:scope.experimentId,revision:6,reservedMicroUsd:estimate.reservedMicroUsd,
    maxStarts:3,maxConcurrent:2,deadlineSeconds:900,aws_calls:mode!=='--dry-run'}));
  if(mode==='--dry-run')return;
  assert.equal(process.env.AWS_PROFILE,'adaptive-rho-deploy');
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}};
  const ddb=new DynamoDBClient(options),ecs=new ECSClient(options),sfn=new SFNClient(options),s3=new S3Client(options);
  try {
    const task=(await ecs.send(new DescribeTaskDefinitionCommand({taskDefinition:scope.taskDefinitionArn}))).taskDefinition;
    assert.equal(task?.status,'ACTIVE');assert.equal(task?.revision,6);assert.equal(task?.cpu,'1024');assert.equal(task?.memory,'2048');
    assert.equal(task.containerDefinitions?.length,1);
    assert.equal(task.containerDefinitions![0].image,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${scope.imageDigest}`);
    assert.equal(task.containerDefinitions![0].readonlyRootFilesystem,true);assert.equal(task.containerDefinitions![0].user,'65532:65532');
    const doc=DynamoDBDocumentClient.from(ddb),transport=new ArtifactTransport(s3,`adaptive-rho-dev-artifacts-${account}-us-east-1`);
    const get=async(pk:string,sk:string)=>(await doc.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',Key:{pk,sk},ConsistentRead:true}))).Item;
    if(execute) {
      for(const [pk,sk] of [[`ADMISSION#${scope.experimentId}`,'STATE'],[`EXPERIMENT#${scope.experimentId}`,'METADATA']])
        assert.equal(await get(pk,sk),undefined,'identity consumed; never resubmit');
      const admission:Admission={work:packet.work,envelope:packet.envelope,rates:packet.rates,month,deadline:now+900,clusterArn:scope.clusterArn};
      await submitExecution(admission,input,packet.baseline_code_revision,now,new DurableAdmission(doc),transport,sfn);
      console.log(JSON.stringify({submitted:true,experiment:scope.experimentId}));
    }
    const adapter=new ReadyInterruptionAws(scope,doc,ecs,sfn,clock);
    let latest:Awaited<ReturnType<typeof adapter.monitorSnapshot>>;
    await monitorReady({
      async snapshot(){
        latest=await adapter.monitorSnapshot();
        const view={status:latest.workflow.status,starts:latest.state.starts,active:latest.state.active,unattached:latest.unattached,
          tasks:latest.tasks,deadline:latest.state.admission.deadline,intentExists:!!latest.intent,
          injectedTask:Number.isSafeInteger(latest.intent?.stop_acknowledged_at)?latest.intent.task_arn:undefined};
        console.log(JSON.stringify({status:view.status,starts:view.starts,active:view.active,outcome:interruptionOutcome(view)}));return view;
      },
      inject:()=>interruptReadyOnce(scope,adapter,clock),cleanup:()=>adapter.cleanupPass(),sleep:()=>delay(5000),
      async finish(view){
        const lifecycle=interruptionOutcome(view);let artifactVerified=false,signal='not-observed',fenceVerified=false;
        if(view.status==='SUCCEEDED'){
          const output=JSON.parse(latest.workflow.output!);
          assert.equal(output.experiment_id,scope.experimentId);assert.equal(output.configuration_hash,scope.configurationHash);
          const aggregate=JSON.parse(Buffer.from(await transport.get(packet.work,output.artifact)).toString());
          assert.equal(aggregate.verified,true);assert.equal(aggregate.discrete_log,'203');
          assert.equal(aggregate.image_digest,scope.imageDigest);assert.equal(aggregate.input_sha256,packet.input_sha256);assert.equal(aggregate.partitions.length,2);
          for(let i=0;i<2;i++){
            const part=JSON.parse(Buffer.from(await transport.get(packet.work,aggregate.partitions[i])).toString());
            assert.equal(part.partition_index,i);assert.equal(part.experiment_id,scope.experimentId);
            assert.equal(part.input_sha256,packet.input_sha256);assert.equal(part.image_digest,scope.imageDigest);
            const rb=Buffer.from(part.files['result.json'].base64,'base64'),mb=Buffer.from(part.files['manifest.json'].base64,'base64');
            assert.equal(contentHash(rb),part.files['result.json'].sha256);assert.equal(contentHash(mb),part.files['manifest.json'].sha256);
            const manifest=JSON.parse(mb.toString()),result=JSON.parse(rb.toString());
            assert.equal(manifest.complete,true);assert.equal(manifest.result_sha256,contentHash(rb));
            for(const record of [manifest,result]){assert.equal(record.experiment_id,scope.experimentId);assert.equal(record.configuration_hash,scope.configurationHash);}
            if(result.verified)assert.equal(result.discrete_log,'203');
          }
          artifactVerified=true;
        }
        if(lifecycle==='recovered-candidate'){
          const intent=latest.intent;assert.equal(intent.kind,'READY_INTERRUPTION_INTENT_V1');assert.equal(intent.spec_sha256,readySpecHash);
          const ready=await new InterruptionReadiness(doc).read({work:packet.work,specSha256:readySpecHash});assert.ok(ready);
          assert.equal(ready.owner,intent.lease_owner);assert.equal(ready.window_end,intent.window_end);
          const lease=await get(`EXPERIMENT#${scope.experimentId}`,`WORK#jobs/execution/${scope.experimentId}/${scope.configurationHash.slice(7)}#PARTITION#0`);
          assert.equal(lease?.status,'COMPLETE');assert.equal(lease.fence,2);assert.notEqual(lease.owner,ready.owner);fenceVerified=true;
          const run=promisify(execFile);
          signal=await readReadySigterm(async r=>{
            const args=['logs','get-log-events','--profile','adaptive-rho-deploy','--region','us-east-1','--log-group-name',r.logGroupName,
              '--log-stream-name',r.logStreamName,'--start-time',String(r.startTime),'--end-time',String(r.endTime),'--limit','250','--start-from-head','--no-paginate','--output','json'];
            if(r.nextToken)args.push('--next-token',r.nextToken);
            return JSON.parse((await run('aws',args,{timeout:15000,maxBuffer:2*1024*1024,env:{...process.env,AWS_MAX_ATTEMPTS:'1',AWS_PAGER:''}})).stdout);
          },intent.task_arn,ready.ready_at,ready.window_end,intent.stop_requested_at,intent.stop_acknowledged_at);
        }
        assert.equal((await get('EXECUTION_GLOBAL','CAPACITY'))?.active,0);
        console.log(JSON.stringify({terminal:true,lifecycle,artifactVerified,signal,fenceVerified,
          recoveryProven:lifecycle==='recovered-candidate'&&artifactVerified&&fenceVerified&&signal==='sigterm-observed'}));
      }
    },clock,resume);
  } finally {ddb.destroy();ecs.destroy();sfn.destroy();s3.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({failed:true,errorType:e?.name??'Error',httpStatus:e?.$metadata?.httpStatusCode,
  instruction:'No automatic retry. Inspect durable state; never resubmit a consumed ID.'}));process.exitCode=1;});
