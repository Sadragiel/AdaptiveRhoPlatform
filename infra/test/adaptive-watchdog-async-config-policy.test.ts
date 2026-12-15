import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import test from 'node:test';

const statement=JSON.parse(readFileSync(resolve(
  __dirname,'../../docs/aws/step14b-watchdog-async-config-read.proposed.json'),'utf8'));

test('watchdog async-config read grant is qualified, regional and read-only',()=>{
  assert.deepEqual(Object.keys(statement).sort(),
    ['Action','Condition','Effect','Resource','Sid'].sort());
  assert.equal(statement.Sid,'InspectAdaptiveWatchdogAsyncInvokeConfig');
  assert.equal(statement.Effect,'Allow');
  assert.equal(statement.Action,'lambda:GetFunctionEventInvokeConfig');
  assert.equal(statement.Resource,
    'arn:aws:lambda:us-east-1:<ACCOUNT_ID>:function:adaptive-rho-dev-adaptive-watchdog:*');
  assert.deepEqual(statement.Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1'}});
  assert(!JSON.stringify(statement).includes('*:*'));
});
