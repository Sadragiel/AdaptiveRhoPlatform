import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EpochWorkPlan, serializeEpochWorkPlan, parseEpochWorkPlan, epochWorkPlanHash, epochWalkIndices, executionProfileHash } from '../lib/epoch-work-plan.js';
import {serializeAdaptiveEpochWorkPlan,parseAdaptiveEpochWorkPlan,adaptiveEpochWorkPlanHash} from '../lib/epoch-work-plan.js';

const directory = resolve(__dirname, '../../schemas/examples/v14b');
const fixture = JSON.parse(readFileSync(resolve(directory, 'epoch-work-plan.example.json'), 'utf8')) as EpochWorkPlan;
const expected = JSON.parse(readFileSync(resolve(directory, 'epoch-work-plan.expected.json'), 'utf8'));
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

test('multi-epoch plans are explicit and never accepted by the legacy route',()=>{
 const adaptive={...fixture,schema_version:'14B.work-plan.2' as const,maximum_total_starts:10};
 const bytes=serializeAdaptiveEpochWorkPlan(adaptive);
 const adaptiveExpected=JSON.parse(readFileSync(resolve(directory,'adaptive-epoch-work-plan.expected.json'),'utf8'));
 assert.equal(adaptiveEpochWorkPlanHash(adaptive),adaptiveExpected.wire_hash);
 assert.deepEqual(adaptive,JSON.parse(readFileSync(resolve(directory,'adaptive-epoch-work-plan.example.json'),'utf8')));
 assert.deepEqual(parseAdaptiveEpochWorkPlan(bytes,adaptiveEpochWorkPlanHash(adaptive)),adaptive);
 assert.throws(()=>parseEpochWorkPlan(bytes,digest(bytes)));
 assert.throws(()=>serializeEpochWorkPlan(adaptive as unknown as EpochWorkPlan));
 assert.throws(()=>serializeAdaptiveEpochWorkPlan({...adaptive,maximum_total_starts:17}));
 assert.throws(()=>parseAdaptiveEpochWorkPlan(serializeEpochWorkPlan(fixture),epochWorkPlanHash(fixture)));
 assert.throws(()=>parseAdaptiveEpochWorkPlan(bytes+'\n',digest(bytes+'\n')));
});

test('shared C#/TypeScript plan bytes hash profile and assignments match frozen vector', () => {
  const text = serializeEpochWorkPlan(fixture);
  assert.equal(epochWorkPlanHash(fixture), expected.wire_hash);
  assert.deepEqual(parseEpochWorkPlan(text, expected.wire_hash), fixture);
  for (let p = 0; p < 2; p++) assert.deepEqual([...epochWalkIndices(fixture, p, expected.walk_count)], expected.partitions[p]);
});

test('wire parsing rejects noncanonical ambiguous and tampered JSON even with recomputed hash', () => {
  const text = serializeEpochWorkPlan(fixture);
  for (const bad of [text + '\n', text.replace('2000', '2e3'), text.replace('2000', '2000.0'),
    text.replace('parity-campaign', '\\u0070arity-campaign'), text.replace('{', '{"desired_workers":1,'),
    text.replace('"schema_version":"14B.work-plan.1",', ''), text.replace('2000', '9007199254740992'),
    text.replace('"maximum_total_starts":3', '"maximum_total_starts":4'),
    text.replace('"desired_workers":2', '"desired_workers":1'), text.replace('}', ',"extra":1}')])
    assert.throws(() => parseEpochWorkPlan(bad, digest(bad)));
  assert.throws(() => parseEpochWorkPlan(text, `sha256:${'0'.repeat(64)}`));
  assert.throws(() => serializeEpochWorkPlan({ ...fixture, campaign_id: 'ends-with-newline\n' }));
});

test('safe integer boundary and1worker schedule remain explicit without changing work coverage', () => {
  const serial = { ...fixture, desired_workers: 1, deadline_unix_seconds: Number.MAX_SAFE_INTEGER };
  serial.execution_profile_hash = executionProfileHash(serial);
  const text = serializeEpochWorkPlan(serial);
  assert.equal(parseEpochWorkPlan(text, digest(text)).deadline_unix_seconds, Number.MAX_SAFE_INTEGER);
  assert.notEqual(epochWorkPlanHash(serial), expected.wire_hash);
  assert.deepEqual([...epochWalkIndices(serial, 0, 7)], expected.partitions[0]);
  assert.throws(() => [...epochWalkIndices(serial, 2, 7)]);
  assert.throws(() => [...epochWalkIndices(serial, 0, 2147483648)]);
});
