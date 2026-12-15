import test from 'node:test';import assert from 'node:assert/strict';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {resolve} from 'node:path';
import {archivedDryRunArgs} from './fixtures/archived-dry-run.js';
const run=promisify(execFile),options={timeout:15000,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,AWS_EC2_METADATA_DISABLED:'true'}};
for(const name of ['run-delivery-approved.ts',...['diagnostic','fault','home','interruption','ready','signal'].map(n=>`run-${n}-step14b-smoke.ts`)])
 test(name+' still rejects the actual archived rate expiry boundary',async()=>{
  await assert.rejects(run(process.execPath,archivedDryRunArgs(resolve(__dirname,'../scripts',name),'expired'),options),(e:any)=>{
   assert.equal(e.code,1);assert.equal(e.stdout.trim(),'');const error=JSON.parse(e.stderr.trim());
   assert.equal(error.failed,true);assert.equal(error.errorType,'Error');return true;});
 });
test('test clock cannot be attached to execute, mixed flags or an arbitrary entry point',async()=>{
 const args=archivedDryRunArgs(resolve(__dirname,'../scripts/run-delivery-approved.ts'));
 for(const flags of [['--execute-approved-delivery'],['--dry-run','extra'],['--inspect']])
  await assert.rejects(run(process.execPath,[...args.slice(0,-1),...flags],options),(e:any)=>e.code===1&&e.stdout.trim()===''&&/AssertionError/.test(e.stderr));
 const other=[...args];other[4]=resolve(__dirname,'../scripts/run-approved-step14b-smoke.ts');await assert.rejects(run(process.execPath,other,options));
});
