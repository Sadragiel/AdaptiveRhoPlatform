import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { fixedStudyPhase, fixedStudyRowsHash, type FixedStudyMode } from '../lib/chapter4-fixed-study.js';
import { FixedStudyPhaseStore, runPhasedFixedStudyWorker, tickFixedStudyPhase, type PhaseStore } from '../lib/chapter4-phase-execution.js';
import { type ArtifactReference } from '../lib/cloud-worker-transports.js';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const arn = (lane: number) => 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + ['a', 'b'][lane].repeat(32);
const ctx = { a:'1', b:'0', cofactor:'4', context_id:'aws-medium-36-000', field_bits:38, full_curve_order:'166146323732',
  generator:{x:'61090080668',y:'88342143401'}, model_mode:'weierstrass', modulus:'166146323731', split:'test',
  subgroup_order:'41536580933', target:{x:'63999258606',y:'26714016407'} };

const exact = process.env.CHAPTER4_PHASE_REFERENCE_DIR;
const profiles = ['static-2', 'scheduled-1-2-1'] as const;
for (const bits of exact ? [36, 40] : [36]) for (const mode of profiles) test(`bounded phase transport completes ${bits}-bit ${mode} without relaunch`, async () => {
  type State = NonNullable<Awaited<ReturnType<PhaseStore['read']>>>;
  const reference = exact && JSON.parse(readFileSync(join(exact, `bits-${bits}.json`), 'utf8')).trials[mode];
  const input = reference ? Buffer.from(JSON.stringify(reference.input) + '\n') :
    encode({ schema:'chapter4-cloud-fixed-work-shard.1', condition:0, repeat:0, context:ctx,
      input_sha256:'sha256:' + '1'.repeat(64), seed:'48927223', treatment:mode });
  const id = `v2-medium-s7q-20261201000001-bits${bits}-` + (mode === 'static-2' ? 'static2' : 'scheduled121');
  const work = { experimentId:id, taskClass:'execution' as const, configurationHash:contentHash(input) };
  const slots = new Map<string, { task_arn: string; status:string }>();
  const starts: Array<[number, number]> = [];
  const roster: string[][] = [];
  const workers: Promise<void>[] = [];
  const data = new Map<string, Uint8Array>();
  const time = () => Math.floor(Date.now()/1000);
  const signal = new AbortController();
  let state: State | undefined;
  let permitSecondaryStop = false;
  let observedStopFence = false;
  let fault: unknown;
  const store: PhaseStore = {
    async read() { return state && structuredClone(state); },
    async initialize() { assert.equal(state, undefined); state = { configuration_hash:work.configurationHash,
      phase:0, status:'prepare', history:[] }; },
    async ready(lane, taskArn) { assert(state?.status === 'prepare'); assert.equal(state[`ready${lane}`], undefined); state[`ready${lane}`] = taskArn; },
    async publish(phase, lane, ref) {
      assert(state?.status === 'run' && state.phase === phase);
      assert.equal(state[`ready${lane}`], ref.task_arn); state[`result${lane}`] = ref;
    },
    async open(phase, at) {
      assert(state?.status === 'prepare' && state.phase === phase);
      if (mode === 'scheduled-1-2-1' && phase === 2) assert.equal(slots.get('secondary')?.status, 'STOPPED');
      state.status = 'run'; state.started_at = at;
    },
    async accept(record) {
      assert(state?.status === 'run' && state.phase === record.phase); state.history.push(record);
      roster.push(record.shards.map(shard => shard.task_arn));
      delete state.result0; delete state.result1;
      if (record.phase === 2) state.status = 'done';
      else { state.phase++; state.status = 'prepare'; }
    }
  };
  const artifacts = {
    async put(_scope: typeof work, raw: Uint8Array): Promise<ArtifactReference> {
      const sha256 = contentHash(raw), key = `${workKey(work)}/objects/${sha256.slice(7)}`;
      data.set(key, raw);
      return { key, versionId:'v1', sha256, bytes:raw.length };
    },
    async get(_scope: typeof work, ref: ArtifactReference) {
      const raw = data.get(ref.key); assert(raw && ref.versionId === 'v1' && contentHash(raw) === ref.sha256); return raw;
    }
  };
  const tokens = ['primary','secondary'] as const;
  const ledger = {
    async slot(_id: string, token: string) {
      const value = slots.get(token); if (!value) throw Error('launch reservation absent'); return value;
    },
    async reserve(_id: string, token: string, _now: number, lane = 0) {
      assert(!slots.has(token)); slots.set(token, { task_arn:arn(lane), status:'RESERVED' }); return {} as never;
    },
    async inspect() { return { active:[...slots.values()].filter(row => row.status !== 'STOPPED').length, starts:slots.size, cancelled:false }; }
  };
  const compute = (lane: number, _deadline: number, phase = 0) => async () => {
    const { offset, width, workers } = fixedStudyPhase(mode as FixedStudyMode, phase);
    const rows = Array.from({length:width/workers}, (_, index) => [offset + lane + index*workers,192,[null,0,0,1],[]]);
    return encode({ schema:'chapter4-cloud-fixed-work-shard.1', input_payload_sha256:work.configurationHash,
      context_id:ctx.context_id, paired_seed:'48927223', phase, lane, work_duration_ns:1000, rss_at_finish_bytes:1000,
      rows, rows_sha256:fixedStudyRowsHash(rows) });
  };
  const launcher = {
    async launch(_id: string, token: string) {
      const lane = token === 'primary' ? 0 : 1;
      starts.push([lane, state!.phase]);
      const worker = runPhasedFixedStudyWorker(work, input, time()+60, lane, arn(lane), store, artifacts, signal.signal,
        exact ? undefined : compute, () => wait(5, undefined, {signal:signal.signal}));
      workers.push(worker.then(() => {
        if (mode === 'static-2' || lane === 0) slots.get(token)!.status = 'STOPPED';
        else permitSecondaryStop = true;
      }, error => { fault = error; }));
      return arn(lane);
    },
    async confirmStopped(_id: string, token: string) {
      if (slots.get(token)?.status === 'STOPPED') return;
      if (token === 'secondary' && permitSecondaryStop && observedStopFence) { slots.get(token)!.status = 'STOPPED'; return; }
      if (token === 'secondary' && permitSecondaryStop) observedStopFence = true;
      throw Error('task is not confirmed stopped');
    }
  };
  try {
    let result;
    for (let i=0; i<(exact ? 800 : 40) && !result; i++) {
      if (fault) throw fault;
      result = await tickFixedStudyPhase(work, input, store, artifacts, ledger, launcher, tokens, time());
      await wait(10);
    }
    assert(result);
    assert.equal(result.total_transitions, 12288);
    assert.equal(result.merged_work_sha256, reference ? reference.trial.tally.rows_sha256 :
      fixedStudyRowsHash(Array.from({length:64}, (_, i) => [i, 192, [null,0,0,1], []])));
    assert.deepEqual(starts, [[0,0], [1,mode === 'static-2' ? 0 : 1]]);
    assert.deepEqual(roster, mode === 'static-2' ? [[arn(0),arn(1)],[arn(0),arn(1)],[arn(0),arn(1)]] :
      [[arn(0)],[arn(0),arn(1)],[arn(0)]]);
    if (mode === 'scheduled-1-2-1') assert(observedStopFence);
  } finally { signal.abort(); await Promise.all(workers); }
});

const localTable = process.env.CHAPTER4_PHASE_DYNAMODB_LOCAL;
test('phase storage rejects duplicate claims and enforces transitions in DynamoDB Local',
  {skip:!localTable}, async () => {
    assert.match(localTable!, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
    const client = new DynamoDBClient({region:'us-east-1', endpoint:localTable, maxAttempts:1,
      credentials:{accessKeyId:'PHASELOCAL',secretAccessKey:'PHASELOCAL'}});
    const doc = DynamoDBDocumentClient.from(client);
    try {
      await client.send(new CreateTableCommand({TableName:'adaptive-rho-dev-control-metadata',
        AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'}, {AttributeName:'sk',AttributeType:'S'}],
        KeySchema:[{AttributeName:'pk',KeyType:'HASH'}, {AttributeName:'sk',KeyType:'RANGE'}],
        BillingMode:'PAY_PER_REQUEST'}));
      const work = {experimentId:'v2-medium-s7q-20261201000001-bits36-scheduled121', taskClass:'execution' as const,
        configurationHash:'sha256:' + '1'.repeat(64)};
      const store = new FixedStudyPhaseStore(doc,work);
      await store.initialize();
      await assert.rejects(store.initialize(), {name:'ConditionalCheckFailedException'});
      await store.ready(0,arn(0));
      await assert.rejects(store.ready(0,arn(1)), {name:'ConditionalCheckFailedException'});
      const start = new Date().toISOString();
      const shard = {task_arn:arn(0), key:'local',versionId:'test',sha256:work.configurationHash,bytes:1};
      await assert.rejects(store.publish(0,0,shard), {name:'ConditionalCheckFailedException'});
      await store.open(0,start);
      await assert.rejects(store.publish(0,0,{...shard,task_arn:arn(1)}), {name:'ConditionalCheckFailedException'});
      await store.publish(0,0,shard);
      await assert.rejects(store.publish(0,0,shard), {name:'ConditionalCheckFailedException'});
      const phase = {phase:0,started_at:start,accepted_at:start,shards:[shard]};
      await store.accept(phase);
      await assert.rejects(store.accept(phase), {name:'ConditionalCheckFailedException'});
      const state = await store.read();
      assert.equal(state?.phase,1);
      assert.equal(state?.status,'prepare');
      assert.equal(state?.ready0,arn(0));
      assert.deepEqual(state?.history,[phase]);
      assert.equal(state?.result0,undefined);
    } finally { client.destroy(); }
  });
