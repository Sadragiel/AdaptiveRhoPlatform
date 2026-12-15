import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, openSync, readFileSync, writeFileSync, fsyncSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ECSClient, DescribeClustersCommand, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient, DescribeExecutionCommand, GetExecutionHistoryCommand, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { DurableAdmission, type Admission } from '../lib/durable-execution.js';
import { type WorkIdentity, contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { fixedStudyIdentity, parseFixedStudyInput, readFixedStudyShard } from '../lib/chapter4-fixed-study.js';
import { submitExecution } from '../lib/execution-submission.js';

const root = process.env.CHAPTER4_QUALIFICATION_ROOT ?? '';
assert(root, 'local qualification package required');
const planPath = join(root, 'release-plan.json');
const expected = process.env.CHAPTER4_PLAN_SHA256;
assert(expected && contentHash(readFileSync(planPath)) === expected, 'reviewed plan hash required');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const plan = read(planPath);
if (plan.runs.some((run: {mode?: string}) => run.mode)
  && (!process.env.CHAPTER4_PROOF_VERIFIER || !existsSync(process.env.CHAPTER4_PROOF_VERIFIER)
    || !process.env.CHAPTER4_PROOF_PYTHON || !existsSync(process.env.CHAPTER4_PROOF_PYTHON)))
  throw new Error('Phased study requires the independent ECS evidence verifier before spending');
const deployment = read(join(root, 'live', 'journal', 'deployment-readback.json'));
assert.equal(deployment.planHash, expected);
assert.equal(deployment.workerImage, plan.imageDigest);
const account = plan.account;
assert.match(account, /^[0-9]{12}$/);
const region = 'us-east-1';
const cluster = `arn:aws:ecs:${region}:${account}:cluster/adaptive-rho-dev-execution`;
const table = 'adaptive-rho-dev-control-metadata';
const taskDefinition = deployment.resources.WorkerTask;
assert.match(taskDefinition, new RegExp(`^arn:aws:ecs:${region}:${account}:task-definition/adaptive-rho-dev-worker:[1-9][0-9]*$`));
const now = () => Math.floor(Date.now() / 1_000);
const rootFor = (id: string) => join(root, 'live', 'runs', id);
const receipt = (id: string, name: string) => join(rootFor(id), name + '.json');
function record(id: string, name: string, value: unknown) {
  const fd = openSync(receipt(id, name), 'wx');
  try { writeFileSync(fd, JSON.stringify({ at: new Date().toISOString(), value })); fsyncSync(fd); }
  finally { closeSync(fd); }
}
const environment = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^AWS_/i.test(k))),
  AWS_MAX_ATTEMPTS: '1', AWS_EC2_METADATA_DISABLED: 'true', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' };
const cli = (command: string[]) => JSON.parse(execFileSync('aws',
  [...command, '--profile', 'adaptive-rho-deploy', '--output', 'json', '--no-cli-pager'],
  { env: environment, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }));

async function main() {
  assert.equal(cli(['sts', 'get-caller-identity', '--region', region]).Account, account);
  const credentials = JSON.parse(execFileSync('aws', ['configure', 'export-credentials',
    '--profile', 'adaptive-rho-deploy', '--format', 'process'],
    { env: environment, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }));
  assert(Date.parse(credentials.Expiration) - Date.now() > 35 * 60_000, 'SSO session too short for the qualification batch');
  const opts = { region, maxAttempts: 1,
    credentials: { accessKeyId: credentials.AccessKeyId, secretAccessKey: credentials.SecretAccessKey, sessionToken: credentials.SessionToken },
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000 } };
  const ddb = new DynamoDBClient(opts), ecs = new ECSClient(opts), s3 = new S3Client(opts), sfn = new SFNClient(opts);
  const doc = DynamoDBDocumentClient.from(ddb);
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  const artifacts = new ArtifactTransport(s3, `adaptive-rho-dev-artifacts-${account}-${region}`, 131_072);
  const idle = async () => {
    const live = (await ecs.send(new DescribeClustersCommand({ clusters: [cluster] }))).clusters?.[0];
    assert(live?.status === 'ACTIVE' && live.runningTasksCount === 0 && live.pendingTasksCount === 0
      && (await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active === 0, 'ECS workload or capacity is not idle');
  };
  const ledger = () => get('MONTH#2026-12', 'EXECUTION_RESERVATIONS');
  function budgets() {
    const live = cli(['budgets', 'describe-budgets', '--region', region, '--account-id', account,
      '--query', 'Budgets[].{name:BudgetName,limit:BudgetLimit.Amount,actual:CalculatedSpend.ActualSpend.Amount,forecast:CalculatedSpend.ForecastedSpend.Amount}']);
    for (const name of ['My Budget', 'adaptive-rho-dev-monthly-5usd', 'AdaptiveRhoPlatform-Monthly-20USD']) {
      const b = live.find((v: any) => v.name === name);
      assert(b && Number.isFinite(+b.actual) && Math.max(+b.actual, +(b.forecast ?? 0)) + plan.pendingUsd + plan.batchUpperBoundUsd <= +b.limit,
        `Budget headroom unavailable for ${name}`);
    }
  }
  try {
    let expectedReserved = plan.ledger.previousReserved;
    if (plan.replacesTerminalRun) {
      assert.equal(plan.runs.length, 3, 'unexpected continuation inventory');
      assert(plan.replacesTerminalRun.status === 'FAILED' || plan.replacesTerminalRun.status === 'TIMED_OUT' ||
        plan.replacesTerminalRun.status === 'ABORTED', 'replaced execution must be terminal');
    } else assert.equal(plan.runs.length, 4);
    for (const run of plan.runs) {
      const id = run.experimentId;
      const parsed = fixedStudyIdentity(id);
      assert(parsed && parsed.bits === run.subgroupBits && parsed.workers === run.concurrentWorkers && parsed.mode === run.mode);
      const deadlineSeconds = run.workerDeadlineSeconds ?? 180;
      assert(deadlineSeconds === 180 || (deadlineSeconds === 300 && parsed.mode === 'scheduled-1-2-1'
        && plan.replacesTerminalRun), 'unqualified worker deadline');
      mkdirSync(rootFor(id), { recursive: true });
      const input = readFileSync(join(root, 'qualification', run.inputFile));
      assert.equal(contentHash(input), run.inputSha256);
      const work = { experimentId: id, taskClass: 'execution', configurationHash: run.inputSha256 } as const;
      parseFixedStudyInput(input, work);
      const executionArn = `arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-execution-smoke:${id}`;
      const startAck = receipt(id, 'start-ack');
      if (existsSync(receipt(id, 'terminal'))) {
        const previous = read(receipt(id, 'terminal')).value;
        assert(previous.executionArn === executionArn && previous.status === 'SUCCEEDED', 'prior qualification row failed');
        expectedReserved += run.reserveMicroUsd;
        continue;
      }
      if (!existsSync(startAck)) {
        for (const stage of ['input', 'admission', 'start'])
          assert(!existsSync(receipt(id, stage + '-intent')), 'pending intent requires read-only reconciliation');
        await idle();
        budgets();
        const month = await ledger();
        assert(month?.cap_micro_usd === plan.ledger.cap && month?.reserved_micro_usd === expectedReserved);
        assert(!await get(`ADMISSION#${id}`, 'STATE') && !await get(`EXPERIMENT#${id}`, 'METADATA'),
          'qualification identity already registered');
        const health = await get('WATCHDOG', 'HEALTH');
        const time = now();
        assert(Number.isSafeInteger(health?.last_success) && health!.last_success <= time && time - health!.last_success <= 85);
        const admission: Admission = { work, month: '2026-12', deadline: time + 900, clusterArn: cluster,
          envelope: { version: '14A.1', region, environment: 'dev', imageDigest: plan.imageDigest,
            maxTaskStarts: parsed.workers, maxConcurrentTasks: parsed.workers, taskDeadlineSeconds: deadlineSeconds, stopGraceSeconds: 20,
            vcpu: 1, memoryGiB: 2, overheadMicroUsd: 45000, maximumMicroUsd: 100000 },
          rates: { id: 'chapter4-qualification-conservative-v1', validUntilEpochSeconds: time + 1200,
            cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } };
        const estimate = estimateEnvelope(admission.envelope, admission.rates, time);
        assert.equal(estimate.reservedMicroUsd, run.reserveMicroUsd);
        class JournaledAdmission extends DurableAdmission {
          override async registerMediumCalibration(...args: Parameters<DurableAdmission['registerMediumCalibration']>) {
            record(id, 'admission-intent', { amount: run.reserveMicroUsd, input: args[2].artifact, workflowArn: executionArn });
            await super.registerMediumCalibration(...args);
            const admitted = await this.inspect(id), row = await ledger();
            assert.equal(admitted.reserved_micro_usd, run.reserveMicroUsd);
            assert.equal(admitted.medium_calibration.taskDefinitionArn, taskDefinition);
            assert.equal(row?.reserved_micro_usd, expectedReserved + run.reserveMicroUsd);
            record(id, 'admission-ack', { cumulative: row?.reserved_micro_usd, amount: admitted.reserved_micro_usd });
          }
        }
        await submitExecution(admission, input, 'a'.repeat(40), time, new JournaledAdmission(doc), {
          async put(scope: WorkIdentity, bytes: Uint8Array) {
            record(id, 'input-intent', { key: workKey(scope), sha256: contentHash(bytes) });
            const pinned = await artifacts.put(scope, bytes);
            assert.deepEqual(Buffer.from(await artifacts.get(scope, pinned)), Buffer.from(bytes));
            record(id, 'input-ack', pinned);
            return pinned;
          }
        }, { async send(cmd: StartExecutionCommand) {
          assert(cmd instanceof StartExecutionCommand && cmd.input.name === id);
          record(id, 'start-intent', { executionArn });
          const result = await sfn.send(cmd);
          assert.equal(result.executionArn, executionArn);
          record(id, 'start-ack', { executionArn, startedAt: result.startDate });
          return result;
        } } as unknown as SFNClient, { taskDefinitionArn: taskDefinition });
        console.log(JSON.stringify({ id, state: 'STARTED', reserveMicroUsd: run.reserveMicroUsd }));
      }
      expectedReserved += run.reserveMicroUsd;
      assert.equal(read(startAck).value.executionArn, executionArn);
      let terminal;
      for (let poll = 0; poll < 105; poll++) {
        const result = await sfn.send(new DescribeExecutionCommand({ executionArn }));
        if (result.status !== 'RUNNING') { terminal = result; break; }
        await wait(10_000);
      }
      assert(terminal, 'no terminal state within the observation window; read-only reconciliation required');
      const history = await sfn.send(new GetExecutionHistoryCommand({ executionArn, includeExecutionData: false, maxResults: 1000 }));
      assert(!history.nextToken);
      if (terminal.status !== 'SUCCEEDED') {
        record(id, 'terminal', { executionArn, status: terminal.status, error: terminal.error,
          history: history.events?.map(e => ({ type: e.type, at: e.timestamp })) });
        throw Error('Qualification failed; reconcile capacity and review before another start');
      }
      assert(terminal.output && terminal.startDate && terminal.stopDate);
      const result = JSON.parse(terminal.output);
      const reportBytes = await artifacts.get(work, result.artifact);
      const report = JSON.parse(Buffer.from(reportBytes).toString());
      const inputRef = read(receipt(id, 'input-ack')).value;
      assert.deepEqual(report.input, inputRef);
      assert(report.experiment_id === id && report.configuration_hash === run.inputSha256 && report.image_digest === plan.imageDigest
        && report.merged_work_sha256 === run.workSha256 && report.total_transitions === 12288
        && report.task_arns.length === parsed.workers);
      const observed = await ecs.send(new DescribeTasksCommand({ cluster, tasks: report.task_arns, include: ['TAGS'] }));
      assert.equal(observed.failures?.length ?? 0, 0);
      assert.equal(observed.tasks?.length, parsed.workers);
      if (parsed.mode) {
        assert(report.schema_version === 'chapter4-fixed-study-phases.1' && report.phases?.length === 3);
        const directory = rootFor(id);
        for (const phase of report.phases) for (const ref of phase.shards) {
          const raw = await artifacts.get(work, ref);
          const name = createHash('sha256').update(ref.key + '\n' + ref.versionId).digest('hex') + '.json';
          const path = join(directory, name);
          if (existsSync(path)) assert.deepEqual(readFileSync(path), Buffer.from(raw));
          else writeFileSync(path, raw, { flag: 'wx' });
        }
        const slots = await doc.send(new QueryCommand({ TableName:table, ConsistentRead:true, Limit:3,
          KeyConditionExpression:'pk = :pk AND begins_with(sk, :launch)',
          ExpressionAttributeValues:{':pk':`ADMISSION#${id}`, ':launch':'LAUNCH#'} }));
        assert(!slots.LastEvaluatedKey && slots.Items?.length === 2);
        const launchAcks = [0, 1].map(lane => {
          const slot = slots.Items!.find(item => item.partition_index === lane);
          assert(slot?.status === 'STOPPED' && slot.task_arn === report.task_arns[lane] && Number.isSafeInteger(slot.launch_requested_at));
          return slot.task_arn;
        });
        await idle();
        const proofPlan = { experiment_id:id, configuration_hash:run.inputSha256, mode:parsed.mode,
          task_definition_arn:taskDefinition, image_digest:plan.imageDigest, expected_work_sha256:run.workSha256 };
        const proofReceipt: Record<string, unknown> = { experiment_id:id, configuration_hash:run.inputSha256, workflow_status:terminal.status,
          accepted_callback_count:history.events!.filter(event => event.type === 'TaskSucceeded').length,
          capacity_before:0, capacity_after:0, unsettled_launch_intents:[], launch_ack_task_arns:launchAcks,
          ecs_describe_tasks:{tasks:observed.tasks, failures:observed.failures ?? []}, phases:report.phases };
        const planFile = join(directory, 'ecs-phase-plan.json'), proofFile = join(directory, 'ecs-phase-readback.json');
        const proofFiles: Array<[string, Record<string, unknown>]> = [[planFile, proofPlan], [proofFile, proofReceipt]];
        for (const [name, value] of proofFiles) {
          if (existsSync(name)) assert.deepEqual(read(name), JSON.parse(JSON.stringify(value)));
          else writeFileSync(name, JSON.stringify(value), {flag:'wx'});
        }
        const independent = JSON.parse(execFileSync(process.env.CHAPTER4_PROOF_PYTHON!,
          [process.env.CHAPTER4_PROOF_VERIFIER!, planFile, proofFile, directory], {encoding:'utf8', timeout:30_000}));
        assert.equal(independent.work_sha256, run.workSha256);
      } else {
        assert.equal(report.partitions.length, parsed.workers);
        for (const [partition, ref] of report.partitions.entries()) {
          const raw = await artifacts.get(work, ref);
          readFixedStudyShard(raw, work, input, partition);
          const rawPath = join(rootFor(id), 'sha256-' + createHash('sha256').update(raw).digest('hex') + '.json');
          if (existsSync(rawPath)) assert.deepEqual(readFileSync(rawPath), Buffer.from(raw));
          else writeFileSync(rawPath, raw, { flag: 'wx' });
        }
      }
      const tasks = observed.tasks!.map(task => {
        assert(task.taskDefinitionArn === taskDefinition && task.lastStatus === 'STOPPED' && task.clusterArn === cluster
          && task.stopCode === 'EssentialContainerExited' && task.containers?.[0]?.exitCode === 0
          && task.containers[0].imageDigest === plan.imageDigest && task.startedAt && task.pullStartedAt && task.stoppedAt);
        return { arn: task.taskArn, createdAt: task.createdAt, pullStartedAt: task.pullStartedAt,
          startedAt: task.startedAt, stoppedAt: task.stoppedAt,
          billableSecondsUpperEstimate: Math.max(60, Math.ceil((task.stoppedAt.getTime() - task.pullStartedAt.getTime()) / 1000)) };
      });
      await idle();
      record(id, 'terminal', { executionArn, status: terminal.status, workflowStartedAt: terminal.startDate,
        workflowStoppedAt: terminal.stopDate, artifact: result.artifact, report, tasks,
        history: history.events?.map(e => ({ type: e.type, at: e.timestamp })) });
      console.log(JSON.stringify({ id, state: 'SUCCEEDED', workers: parsed.workers, transitions: report.total_transitions }));
    }
  } finally { ddb.destroy(); sfn.destroy(); ecs.destroy(); s3.destroy(); }
}
main().catch(error => { console.error(String(error?.message ?? error).slice(0, 800)); process.exitCode = 1; });
