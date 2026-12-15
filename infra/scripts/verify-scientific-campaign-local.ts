import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { CreateTableCommand, DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';

async function main() {
  const [endpoint, mode] = process.argv.slice(2);
  assert.equal(process.argv.length, 4); assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(['create', 'resume'].includes(mode));
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' },
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
  const doc = DynamoDBDocumentClient.from(raw), table = 'campaign-local';
  const clock = () => 1_800_000_000; // Synthetic fixed clock/rates, not live authorization.
  const envelope: CampaignEnvelopeV2 = { version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
    maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2,
    stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: `sha256:${'a'.repeat(64)}`, taskDeadlineSeconds: 60 }])) as CampaignEnvelopeV2['stages'],
    stopGraceSeconds: 60, overheadMicroUsd: 1000, maximumMicroUsd: 1_000_000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: clock() + 10000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const store = new ScientificCampaignStoreV2(doc, table, clock);
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  const arn = (n: number) => `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${n.toString(16).padStart(32, '0')}`;
  try {
    for (let n = 0; ; n++) { try { await raw.send(new ListTablesCommand({})); break; } catch (e) { if (n === 30) throw e; await delay(250); } }
    if (mode === 'create') {
      await raw.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }] }));
      let lost = false;
      const uncertain = new ScientificCampaignStoreV2({ config: doc.config, async send(command: any) {
        const result = await doc.send(command);
        if (command.constructor.name === 'TransactWriteCommand' && !lost) { lost = true; throw new Error('injected lost committed response'); }
        return result;
      } } as any, table, clock);
      await assert.rejects(uncertain.register('v2-fixture', `sha256:${'b'.repeat(64)}`, envelope, rates, clock() + 9000), /lost committed/);
      const registration = await store.inspect('v2-fixture');
      const duplicate = await Promise.allSettled(Array.from({ length: 8 }, () => store.register('v2-fixture', `sha256:${'b'.repeat(64)}`, envelope, rates, clock() + 9000)));
      assert.equal(duplicate.filter(r => r.status === 'fulfilled').length, 0);
      const month = await get(`MONTH#${registration.registration.month}`, 'EXECUTION_RESERVATIONS');
      assert.equal(month?.reserved_micro_usd, registration.state.reservedMicroUsd);
      await assert.rejects(doc.send(new PutCommand({ TableName: table,
        Item: { pk: 'ADMISSION#v2-fixture', sk: 'STATE', kind: 'ADMISSION' }, ConditionExpression: 'attribute_not_exists(pk)' })));
      // Real concurrent transactions: one attempt and one global slot, never eight.
      await Promise.allSettled(Array.from({ length: 8 }, () => store.reserve('v2-fixture', 'a', 'execution')));
      assert.equal((await store.inspect('v2-fixture')).state.attempts.length, 1);
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 1);
      // Unknown committed reserve keeps capacity and is recovered read-only after restart.
      lost = false;
      await assert.rejects(uncertain.reserve('v2-fixture', 'b', 'execution'), /lost committed/);
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 2);
      console.log('CREATE_PASS lost registration/reservation replies; duplicate debit prevented; active=2');
    } else {
      const before = await store.inspect('v2-fixture');
      assert.equal(before.state.attempts.length, 2);
      assert.deepEqual(await store.reserve('v2-fixture', 'b', 'execution'), { created: false });
      await assert.rejects(store.reserve('v2-fixture', 'c', 'training'));
      for (let i = 0; i < 2; i++) {
        const a = i === 0 ? 'a' : 'b'; await store.attach('v2-fixture', a, arn(i));
        await Promise.allSettled(Array.from({ length: 8 }, () => store.releaseStopped('v2-fixture', a, { taskArn: arn(i), lastStatus: 'STOPPED' })));
      }
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 0);
      await store.reserve('v2-fixture', 'replacement', 'execution');
      await assert.rejects(store.reserve('v2-fixture', 'extra-execution', 'execution'));
      await store.attach('v2-fixture', 'replacement', arn(3));
      await store.releaseStopped('v2-fixture', 'replacement', { taskArn: arn(3), lastStatus: 'STOPPED' });
      for (const [index, stage] of ['generation', 'evaluation', 'training', 'selection', 'reduction'].entries()) {
        await store.reserve('v2-fixture', stage, stage as any); await store.attach('v2-fixture', stage, arn(index + 4));
        await store.releaseStopped('v2-fixture', stage, { taskArn: arn(index + 4), lastStatus: 'STOPPED' });
      }
      await assert.rejects(store.reserve('v2-fixture', 'ninth', 'generation'));
      await store.cancel('v2-fixture');
      const after = await store.inspect('v2-fixture'); assert.equal(after.state.attempts.length, 8); assert.equal(after.state.cancelled, true);
      const monthKey = { pk: `MONTH#${after.registration.month}`, sk: 'EXECUTION_RESERVATIONS' };
      assert.equal((await get(monthKey.pk, monthKey.sk))?.reserved_micro_usd, before.state.reservedMicroUsd);
      // Simulated other-route occupied capacity, real global capacity transaction.
      await store.register('v2-other', `sha256:${'d'.repeat(64)}`, envelope, rates, clock() + 9000);
      await doc.send(new PutCommand({ TableName: table, Item: { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY', active: 2 } }));
      await assert.rejects(store.reserve('v2-other', 'first', 'generation'));
      assert.equal((await store.inspect('v2-other')).state.attempts.length, 0);
      await doc.send(new PutCommand({ TableName: table, Item: { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY', active: 0 } }));
      await store.cancel('v2-other');
      await assert.rejects(store.reserve('v2-other', 'after-cancel', 'generation'));
      await store.register('v2-cancel-race', `sha256:${'e'.repeat(64)}`, envelope, rates, clock() + 9000);
      let raced = false;
      const raceStore = new ScientificCampaignStoreV2({ config: doc.config, async send(command: any) {
        const result = await doc.send(command);
        if (!raced && command.constructor.name === 'GetCommand' && command.input.Key.pk === 'EXECUTION_GLOBAL') {
          raced = true; await store.cancel('v2-cancel-race');
        }
        return result;
      } } as any, table, clock);
      await assert.rejects(raceStore.reserve('v2-cancel-race', 'race', 'generation'));
      assert.equal((await store.inspect('v2-cancel-race')).state.attempts.length, 0);
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 0);
      // Existing consumption from another route prevents v2 from getting its own extra cap.
      await doc.send(new PutCommand({ TableName: table, Item: { ...monthKey, reserved_micro_usd: 4_000_000 } }));
      await assert.rejects(store.register('v2-over-cap', `sha256:${'c'.repeat(64)}`, envelope, rates, clock() + 9000));
      assert.equal(await get('SCIENTIFIC_CAMPAIGN#v2-over-cap', 'STATE'), undefined);
      console.log('RESUME_PASS restart; CAS release; 8/2/3 bounds; no refund; shared monthly cap');
    }
  } finally { raw.destroy(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
