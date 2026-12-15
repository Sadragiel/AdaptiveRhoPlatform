import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ECSClient } from '@aws-sdk/client-ecs';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ReadyInterruptionAws } from './support/ready-interruption-aws.js';
import { readySpecHash, validateReadyScope } from './support/ready-interruption-guard.js';
import { InterruptionReadiness } from '../lib/interruption-readiness.js';
import { interruptionOutcome } from './support/interruption-outcome.js';
import { readReadySigterm } from './support/ready-interruption-logs.js';

// Read-only CLI. Never submits, injects, cleans up, or declares artifact recovery.
// Usage: AWS_PROFILE=adaptive-rho-deploy ADAPTIVE_RHO_ACCOUNT_ID=... tsx ...
// --inspect <reviewed-deployed-task-revision> <reviewed-envelope-hash>
async function main() {
  assert.equal(process.argv.length,5);assert.equal(process.argv[2],'--inspect');
  assert.equal(process.env.AWS_PROFILE,'adaptive-rho-deploy');
  const account=process.env.ADAPTIVE_RHO_ACCOUNT_ID;assert.match(account??'',/^[0-9]{12}$/);
  const scope={experimentId:'step14b-interrupt-ready-20260911',
    configurationHash:'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b',
    imageDigest:'sha256:67909c689d9a0b8e0329c51ea9495602925bb1da94aa27bd1dc0c1b5f8d02e0f',
    envelopeHash:process.argv[4],clusterArn:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
    taskDefinitionArn:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:${process.argv[3]}`};
  validateReadyScope(scope);
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}};
  const ddb=new DynamoDBClient(options),ecs=new ECSClient(options),sfn=new SFNClient(options);
  try {
    const doc=DynamoDBDocumentClient.from(ddb),adapter=new ReadyInterruptionAws(scope,doc,ecs,sfn,()=>Math.floor(Date.now()/1000));
    const snapshot=await adapter.monitorSnapshot(),intent=snapshot.intent;
    let signal='not-attempted';
    if(intent?.stop_acknowledged_at!==undefined) {
      assert.equal(intent.kind,'READY_INTERRUPTION_INTENT_V1');assert.equal(intent.spec_sha256,readySpecHash);
      const ready=await new InterruptionReadiness(doc).read({work:{taskClass:'execution',experimentId:scope.experimentId,
        configurationHash:scope.configurationHash},specSha256:readySpecHash});
      assert.ok(ready);assert.equal(ready.owner,intent.lease_owner);assert.equal(ready.window_end,intent.window_end);
      const run=promisify(execFile);
      signal=await readReadySigterm(async request=>{
        const args=['logs','get-log-events','--profile','adaptive-rho-deploy','--region','us-east-1',
          '--log-group-name',request.logGroupName,'--log-stream-name',request.logStreamName,
          '--start-time',String(request.startTime),'--end-time',String(request.endTime),'--limit','250',
          '--start-from-head','--no-paginate','--output','json'];
        if(request.nextToken)args.push('--next-token',request.nextToken);
        const result=await run('aws',args,{timeout:15000,maxBuffer:2*1024*1024,
          env:{...process.env,AWS_MAX_ATTEMPTS:'1',AWS_PAGER:''}});
        return JSON.parse(result.stdout);
      },intent.task_arn,ready.ready_at,ready.window_end,intent.stop_requested_at,intent.stop_acknowledged_at);
    }
    const lifecycle=interruptionOutcome({status:snapshot.workflow.status,starts:snapshot.state.starts,active:snapshot.state.active,
      unattached:snapshot.unattached,tasks:snapshot.tasks,injectedTask:intent?.stop_acknowledged_at!==undefined?intent.task_arn:undefined});
    console.log(JSON.stringify({experiment:scope.experimentId,lifecycle,signal,artifactProof:'not-checked',recoveryProven:false}));
  } finally {ddb.destroy();ecs.destroy();sfn.destroy();}
}
main().catch(error=>{console.error(JSON.stringify({failed:true,errorName:error?.name??'Error',
  message:'Inspection stopped. No mutation or retry was performed.'}));process.exitCode=1;});
