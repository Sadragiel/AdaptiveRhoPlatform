import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import {archivedDryRunArgs} from './fixtures/archived-dry-run.js';
const cli=resolve(__dirname,'../scripts/run-ready-step14b-smoke.ts');
test('ready dry-run pins revision6, input/spec/envelope without AWS access',()=>{
 const result=execFileSync(process.execPath,archivedDryRunArgs(cli),{cwd:resolve(__dirname,'..'),encoding:'utf8',timeout:15000,
  env:{...process.env,AWS_PROFILE:'nonexistent-offline-profile',AWS_EC2_METADATA_DISABLED:'true'}});
 const r=JSON.parse(result.trim());assert.equal(r.aws_calls,false);assert.equal(r.revision,6);assert.equal(r.reservedMicroUsd,122680);
});
test('ready CLI rejects old flags and extra arguments',()=>{
 for(const args of [['--execute-approved-interruption-smoke'],['--dry-run','extra']]){
  assert.throws(()=>execFileSync(process.execPath,['--import','tsx',cli,...args],{cwd:resolve(__dirname,'..'),encoding:'utf8',stdio:'pipe',timeout:15000}),
    (e:any)=>e.status===1 && JSON.parse(e.stderr.trim()).errorType==='AssertionError');
 }
});
