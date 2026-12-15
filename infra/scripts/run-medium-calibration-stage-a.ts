import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DescribeClustersCommand, DescribeTasksCommand, ECSClient } from '@aws-sdk/client-ecs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DescribeExecutionCommand, GetExecutionHistoryCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { type Admission, DurableAdmission } from '../lib/durable-execution.js';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { ArtifactTransport, type ArtifactReference } from '../lib/cloud-worker-transports.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { mediumInput, readMediumPartitionResult } from '../lib/medium-calibration-route.js';
import { submitExecution } from '../lib/execution-submission.js';
import { MEDIUM_STOP_CONTROL_DEADLINE_SECONDS, mediumStopControlIds } from '../lib/medium-calibration-admission.js';

const account = process.env.STAGE_A_AWS_ACCOUNT ?? '';
assert(account && /^[0-9]{12}$/.test(account), 'Exact AWS account required');
const region = 'us-east-1';
const clusterArn = `arn:aws:ecs:${region}:${account}:cluster/adaptive-rho-dev-execution`;
const bucket = `adaptive-rho-dev-artifacts-${account}-${region}`;
const table = 'adaptive-rho-dev-control-metadata';
const historicalImage = 'sha256:b707c9a2844d0e6a8923c0d5e2ed8cd637ea463ff73a153cb536eade1da87231';
const root = process.env.STAGE_A_RUN_ROOT;
assert(root, 'durable root required');
const journal = join(root, 'journal');
const file = (name: string) => join(journal, `${name}.json`);
const save = (name: string, value: unknown) => {
  const out = openSync(file(name), 'wx');
  try { writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), value })); fsyncSync(out); }
  finally { closeSync(out); }
};
const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));
const approved = 'RESEARCH-FAST-PATH-MEDIUM-CALIBRATION-STAGE-A-ADMISSION-20261208';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const deployment = read('deployment-readback');
const taskDefinitionArn = deployment.resources.WorkerTask;
assert.match(taskDefinitionArn, new RegExp(`^arn:aws:ecs:${region}:${account}:task-definition/adaptive-rho-dev-worker:[1-9][0-9]*$`));
assert(read('watchdog-cutover-health').worker === taskDefinitionArn);

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^AWS_/i.test(key)));
const cli = (service: string, operation: string, args: string[]) => JSON.parse(execFileSync('aws', [service, operation, ...args,
  '--profile', 'adaptive-rho-deploy', '--region', region, '--output', 'json', '--no-cli-pager'],
  { env: { ...cleanEnv, AWS_MAX_ATTEMPTS: '1', AWS_EC2_METADATA_DISABLED: 'true', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' },
    encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: ['ignore','pipe','pipe'] }));

async function main() {
  assert.equal(cli('sts','get-caller-identity', []).Account, account);
  const keys = JSON.parse(execFileSync('aws', ['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],
    { env: cleanEnv, encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: ['ignore','pipe','pipe'] }));
  assert(keys.AccessKeyId && keys.SecretAccessKey && keys.SessionToken && Date.parse(keys.Expiration) > Date.now() + 25 * 60_000, 'AWS session lifetime insufficient');
  const options = { region, maxAttempts: 1, credentials: { accessKeyId: keys.AccessKeyId, secretAccessKey: keys.SecretAccessKey, sessionToken: keys.SessionToken },
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const dynamo = new DynamoDBClient(options), doc = DynamoDBDocumentClient.from(dynamo), ecs = new ECSClient(options), sfn = new SFNClient(options), s3 = new S3Client(options);
  const artifacts = new ArtifactTransport(s3, bucket, 32768);
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  const idle = async () => {
    const cap = await get('EXECUTION_GLOBAL','CAPACITY');
    const live = (await ecs.send(new DescribeClustersCommand({clusters:[clusterArn]}))).clusters?.[0];
    assert(live?.status === 'ACTIVE' && live.runningTasksCount === 0 && live.pendingTasksCount === 0 && cap?.active === 0, 'ECS workload is not idle');
  };

  try {
    const mode = process.env.STAGE_A_MODE;
    assert(mode === undefined || mode === 'stop-control-retry' || mode === 'stop-control-witness', 'unexpected Stage A mode');
    const witness = mode === 'stop-control-witness';
    const retry = mode === 'stop-control-retry' || witness;
    const configured = mediumStopControlIds();
    const retryId = witness ? configured.witness : configured.retry;
    const runPrefix = process.env.MEDIUM_CALIBRATION_RUN_PREFIX;
    assert(retry ? retryId : runPrefix && /^v2-medium-a-[0-9]{14}$/.exec(runPrefix)?.[0] === runPrefix,
      'missing or invalid stage A run identity');
    const image = witness ? read('stop-control-retry-baseline').imageDigest : historicalImage;
    assert.match(image, /^sha256:[a-f0-9]{64}$/);
    const expectedCap = witness ? 12765752 : 12744112;
    const expectedReserved = witness ? 12683912 : 12602072;
    if (retry) {
      const baseline = read('stop-control-retry-baseline');
      assert.equal(baseline.experimentId, retryId);
      assert.equal(baseline.cap, expectedCap);
      assert.equal(baseline.reserved, expectedReserved);
      assert.equal(baseline.remainingMicroUsd, expectedCap - expectedReserved);
      assert.equal(baseline.priorCalibration, 'SUCCEEDED');
      assert.equal(baseline.priorStopControl, 'FAILED');
    }
    const phases = retry ? ['stop-control'] as const : ['calibration','stop-control'] as const;
    for (const phase of phases) {
      const configuredId = retry ? retryId : `${runPrefix}-${phase}`;
      assert(configuredId, 'missing stage A stop-control identity');
      const experimentId = configuredId;
      const exercise = mediumInput(experimentId,image);
      const control = phase === 'stop-control';
      const at = nowSeconds();
      assert(new Date(at * 1000).toISOString().startsWith('2026-12-'), 'Stage A period expired');
      const admission: Admission = { work: exercise.work, clusterArn, month: '2026-12', deadline: at + 900,
        envelope: { version:'14A.1', region, environment:'dev', imageDigest:image, maxTaskStarts:2, maxConcurrentTasks:2,
          taskDeadlineSeconds:retry ? MEDIUM_STOP_CONTROL_DEADLINE_SECONDS : control ? 40 : 160, stopGraceSeconds:20, vcpu:1, memoryGiB:2,
          overheadMicroUsd:control ? 75000 : 170000, maximumMicroUsd:control ? 100000 : 300000 },
        rates: { id:'stage-a-us-east-1-linux-x86-20261208-conservative', validUntilEpochSeconds:at+1200,
          cpuMicroUsdPerSecond:12, memoryMicroUsdPerGiBSecond:2, ipv4MicroUsdPerSecond:2 } };
      const cost = estimateEnvelope(admission.envelope, admission.rates, at);
      const executionArn = `arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-execution-smoke:${experimentId}`;
      if (existsSync(file(`${phase}-terminal`))) {
        const completed = read(`${phase}-terminal`).value;
        assert(completed.state === 'SUCCEEDED' && completed.executionArn === executionArn, 'Terminal receipt mismatch');
        if (!control) assert(completed.summaries.some((result: {status: string})=>result.status === 'solved'), 'Prior calibration had no verified solution');
        continue;
      }
      if (!existsSync(file(`${phase}-start-ack`))) {
        for (const step of ['input','admission','start']) assert(!existsSync(file(`${phase}-${step}-intent`)), 'Uncertain prior call requires read-only reconciliation');
        await idle();
        const baseLedger = await get('MONTH#2026-12','EXECUTION_RESERVATIONS');
        assert(baseLedger?.cap_micro_usd === expectedCap && Number.isSafeInteger(baseLedger.reserved_micro_usd)
          && baseLedger.reserved_micro_usd + cost.reservedMicroUsd <= baseLedger.cap_micro_usd, 'Insufficient approved ledger headroom');
        if (retry) assert.equal(baseLedger!.reserved_micro_usd, expectedReserved, 'retry requires a fresh ledger approval after drift');
        const reservedOther = retry ? 257960 : control ? read('calibration-admission-ack').value.reserve : 0;
        if (witness) assert.equal(cost.reservedMicroUsd, 81840, 'witness reservation differs');
        else assert(reservedOther + cost.reservedMicroUsd <= 400000, 'Stage A combined reserve exceeds approval');
        const budgets = cli('budgets','describe-budgets',['--account-id',account, '--query','Budgets[].{Name:BudgetName,Limit:BudgetLimit.Amount,Actual:CalculatedSpend.ActualSpend.Amount,Forecast:CalculatedSpend.ForecastedSpend.Amount,Updated:LastUpdatedTime}']);
        for (const name of ['My Budget','adaptive-rho-dev-monthly-5usd','AdaptiveRhoPlatform-Monthly-20USD']) {
          const b = budgets.find((row: any) => row.Name === name);
          assert(b && Number.isFinite(+b.Actual) && Math.max(+b.Actual, +(b.Forecast ?? 0)) + (retry ? .142040 : .4) < +b.Limit, `AWS budget headroom ${name}`);
        }
        assert(!await get(`ADMISSION#${experimentId}`,'STATE') && !await get(`EXPERIMENT#${experimentId}`,'METADATA'), 'Stage A identity already consumed');
        class JournaledAdmission extends DurableAdmission {
          override async registerMediumCalibration(...args: Parameters<DurableAdmission['registerMediumCalibration']>) {
            save(`${phase}-admission-intent`, { approved, experimentId, reserve: cost.reservedMicroUsd, taskDefinitionArn, input: args[2].artifact });
            await super.registerMediumCalibration(...args);
            const admitted = await this.inspect(experimentId);
            const bound = await get(`EXPERIMENT#${experimentId}`,`INPUT#${workKey(exercise.work)}`);
            const changed = await get('MONTH#2026-12','EXECUTION_RESERVATIONS');
            assert.equal(admitted.reserved_micro_usd,cost.reservedMicroUsd);
            assert.equal(admitted.medium_calibration.taskDefinitionArn,taskDefinitionArn);
            assert.deepEqual(bound?.artifact,args[2].artifact);
            assert(changed?.cap_micro_usd === baseLedger!.cap_micro_usd && changed!.reserved_micro_usd === baseLedger!.reserved_micro_usd+cost.reservedMicroUsd);
            save(`${phase}-admission-ack`,{experimentId,reserve:cost.reservedMicroUsd, cumulative:changed!.reserved_micro_usd});
          }
        }
        const run = new JournaledAdmission(doc);
        const staged = { async put(work: Admission['work'], bytes: Uint8Array) {
          save(`${phase}-input-intent`,{approved,experimentId,sha256:contentHash(bytes),key:workKey(work)});
          const ref = await artifacts.put(work,bytes);
          assert.deepEqual(Buffer.from(await artifacts.get(work,ref)),Buffer.from(bytes));
          save(`${phase}-input-ack`,ref);
          return ref;
        } };
        const start = { async send(command: StartExecutionCommand) {
          assert(command instanceof StartExecutionCommand && command.input.name === experimentId);
          save(`${phase}-start-intent`,{approved,executionArn});
          const result = await sfn.send(command);
          assert.equal(result.executionArn,executionArn);
          save(`${phase}-start-ack`,{executionArn});
          return result;
        } } as unknown as SFNClient;
        let submissionTime: number | undefined;
        for (let observation = 0; observation < 25; observation++) {
          const health = await get('WATCHDOG', 'HEALTH');
          const observedAt = nowSeconds();
          const heartbeat = health?.last_success;
          console.log(JSON.stringify({ readOnlyWatchdogCheck: { observedAt, heartbeat: heartbeat ?? null } }));
          if (Number.isSafeInteger(heartbeat) && heartbeat <= observedAt && observedAt - heartbeat <= 85) {
            submissionTime = observedAt;
            break;
          }
          await delay(4000);
        }
        assert(submissionTime !== undefined, 'Scheduled watchdog heartbeat is not fresh');
        await submitExecution(admission,exercise.input,'a'.repeat(40),submissionTime,run,staged,start,{taskDefinitionArn});
        console.log(JSON.stringify({phase,started:true,reservedMicroUsd:cost.reservedMicroUsd}));
      }
      const begun = read(`${phase}-start-ack`);
      assert.equal(begun.value.executionArn,executionArn);
      let terminal;
      for (let attempt=0; attempt<120; attempt++) {
        const run = await sfn.send(new DescribeExecutionCommand({executionArn}));
        assert.equal(run.executionArn,executionArn);
        if (run.status !== 'RUNNING') { terminal=run; break; }
        await delay(10000);
      }
      assert(terminal,'Stage A workflow did not reach terminal state');
      if (terminal.status !== 'SUCCEEDED' || !terminal.output) {
        const history = await sfn.send(new GetExecutionHistoryCommand({executionArn,includeExecutionData:false,reverseOrder:true,maxResults:25}));
        save(`${phase}-terminal-failure`,{state:terminal.status,history:history.events?.map(e=>({id:e.id,type:e.type}))});
        throw Error(`${phase} terminal ${terminal.status}`);
      }
      const output = JSON.parse(terminal.output);
      assert.equal(output.experiment_id,experimentId);
      assert.equal(output.configuration_hash,exercise.work.configurationHash);
      const report = JSON.parse(Buffer.from(await artifacts.get(exercise.work,output.artifact as ArtifactReference)).toString());
      assert.equal(report.experiment_id,experimentId);
      assert.equal(report.image_digest,image);
      assert.equal(report.partitions.length,2);
      assert.deepEqual(Buffer.from(await artifacts.get(exercise.work,report.input)),exercise.input);
      const summaries = await Promise.all(report.partitions.map(async (ref: ArtifactReference, i: number) =>
        readMediumPartitionResult(await artifacts.get(exercise.work,ref),exercise.work,image,i)));
      assert.deepEqual(summaries,report.summaries);
      assert(Array.isArray(report.task_arns) && report.task_arns.length===2 && new Set(report.task_arns).size===2);
      const observed=await ecs.send(new DescribeTasksCommand({cluster:clusterArn,tasks:report.task_arns}));
      assert.equal(observed.failures?.length ?? 0,0);
      assert.equal(observed.tasks?.length,2);
      const tasks=observed.tasks!.map(task=>{
        assert(task.taskArn && report.task_arns.includes(task.taskArn) && task.clusterArn===clusterArn && task.taskDefinitionArn===taskDefinitionArn
          && task.lastStatus==='STOPPED' && task.containers?.[0]?.imageDigest===image && task.pullStartedAt && task.stoppedAt);
        if(control) assert.equal(task.stopCode,'UserInitiated');
        if (retry) {
          assert(task.startedAt && task.stoppingAt && task.stoppingAt > task.startedAt, 'control did not stop a running container');
          assert.equal(task.stoppedReason, 'Adaptive Rho bounded watchdog stop');
        }
        const seconds = Math.max(60,Math.ceil((task.stoppedAt.getTime()-task.pullStartedAt.getTime())/1000));
        assert(seconds <= cost.billableSecondsPerStart,'Fargate interval exceeded the phase limit');
        return {arn:task.taskArn,seconds,code:task.stopCode};
      });
      await idle();
      save(`${phase}-terminal`,{state:'SUCCEEDED',executionArn,artifact:output.artifact,partitions:report.partitions,summaries,tasks});
      console.log(JSON.stringify({phase,terminal:'SUCCEEDED',summaries,tasks}));
      if(!control) assert(summaries.some(x=>x.status==='solved'),'Stage A calibration had no verified solution');
    }
  } finally { ecs.destroy();sfn.destroy();s3.destroy();dynamo.destroy(); }
}

main().catch(error => { console.error(String(error?.message??error).slice(0,800)); process.exitCode=1; });
