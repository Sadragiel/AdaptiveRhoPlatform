import test from 'node:test';
import assert from 'node:assert/strict';
import {priceAdaptiveDynamoItems, adaptiveGatewayItemSensitivity, adaptiveHostCostScenario} from '../lib/adaptive-cost-inventory.js';
const rates = {readNanoUsd: 125, writeNanoUsd: 625};
test('transaction condition charges per full item WRUs, not one API call or an RRU', () => {
  const a = priceAdaptiveDynamoItems([{label: 'guard', calls: 10, itemBytes: 32769, operation: 'transaction-condition'}], rates);
  assert.equal(a.lines[0].units, 660); assert.equal(a.microUsd, 413);
  assert.equal(a.lines[0].unit, 'WRU');
});
test('strong reads round each item to 4KiB, monetary totals round only at line level', () => {
  const a = priceAdaptiveDynamoItems([{label: 'read', calls: 9, itemBytes: 4097, operation: 'strong-read'}], rates);
  assert.equal(a.lines[0].units, 18); assert.equal(a.microUsd, 3);
});
for (const n of [-1, 1.5, NaN, Infinity, 409601]) test('invalid item size rejected: '+n, () => {
  assert.throws(() => priceAdaptiveDynamoItems([{label: 'x', calls: 1, itemBytes: n, operation: 'write'}], rates));
});
test('empty, duplicate and unknown operations rejected', () => {
  const x = {label: 'a', calls: 1, itemBytes: 1, operation: 'write' as const};
  assert.throws(() => priceAdaptiveDynamoItems([], rates));
  assert.throws(() => priceAdaptiveDynamoItems([x,x], rates));
  assert.throws(() => priceAdaptiveDynamoItems([{...x, operation: 'condition-read' as any}], rates));
});
const scenario = {starts: 8, samples: 16, ticks: 8, windowSeconds: 3600, initializationSeconds: 10,
  controllerTimeoutSeconds: 125, completionTimeoutSeconds: 125};
test('compute inventory includes real host floors, cold starts, watchdog and all transitions', () => {
  const c = adaptiveHostCostScenario(scenario);
  assert.equal(c.workersMicroUsd, 21600); assert.equal(c.lambdas.gateway.calls, 352);
  assert.equal(c.lambdas.controller.microUsd, 9192); assert.equal(c.lambdas.watchdog.calls, 64);
  assert.equal(c.microUsd, 145880); assert.equal(c.financialPass, false);
  assert.throws(() => adaptiveHostCostScenario({...scenario, controllerTimeoutSeconds: 30}));
});
test('small cursor update prices the entire bootstrap and does not pretend to be a complete estimate', () => {
  const r = adaptiveGatewayItemSensitivity({...rates, starts: 8, samples: 16, sessionItemBytes: 32768,
    bootstrapItemBytes: 65536, grantItemBytes: 4096, healthItemBytes: 1024, sampleItemBytes: 4096,
    parentReserveMicroUsd: 828440, adaptiveComputeMicroUsd: adaptiveHostCostScenario(scenario).microUsd});
  assert.equal(r.lines.find(x => x.label === 'bootstrap-progress-cursor-update')!.units, 16384);
  assert.equal(r.financialPass, false); assert.equal(r.launchAuthorized, false); assert(r.omissions.length > 0);
  assert.equal(r.status, 'REJECT_THIS_PLANNING_SCENARIO');
});
test('even fitting partial scenarios never authorize money', () => {
  const c = adaptiveHostCostScenario({...scenario, samples: 8});
  const r = adaptiveGatewayItemSensitivity({...rates, starts: 8, samples: 8, sessionItemBytes: 8192,
    bootstrapItemBytes: 16384, grantItemBytes: 4096, healthItemBytes: 1024, sampleItemBytes: 2048,
    parentReserveMicroUsd: 828440, adaptiveComputeMicroUsd: c.microUsd});
  assert.equal(r.status, 'INCOMPLETE_NOT_PASS'); assert.equal(r.financialPass, false);
});
