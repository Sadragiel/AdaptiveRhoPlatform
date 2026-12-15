import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {archivedDryRunArgs} from './fixtures/archived-dry-run.js';
const run=promisify(execFile),script=resolve(__dirname,'../scripts/run-delivery-approved.ts');
const options={timeout:15000,maxBuffer:4096,env:{...process.env,AWS_PROFILE:'nonexistent-delivery-test-profile'}};
test('paid entry dry-run is credential-free and does not authorize a launch',async()=>{
  const result=await run(process.execPath,archivedDryRunArgs(script),options);
  const value=JSON.parse(result.stdout);assert.equal(value.aws_calls,false);assert.equal(value.approval_required,true);
  assert.equal(value.reserved_micro_usd,115120);
});
test('paid entry rejects wrong/extra flags and absent approval record',async()=>{
  for(const args of [['--execute'],['--dry-run','extra'],['--execute-approved-delivery']])
    await assert.rejects(run(process.execPath,['--import','tsx',script,...args],options));
});
