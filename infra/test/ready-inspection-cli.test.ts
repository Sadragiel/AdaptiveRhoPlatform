import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
test('ready inspection CLI rejects mutation flags and invalid scope before AWS',()=>{
  const cli=resolve(__dirname,'../scripts/inspect-ready-interruption.ts');
  for(const args of [['--execute-approved-interruption-smoke'],['--inspect','0','b'.repeat(64)],['--inspect','6','bad-hash']]) {
    let failed=false;
    try {execFileSync(process.execPath,['--import','tsx',cli,...args],{encoding:'utf8',stdio:'pipe',timeout:15000,
      env:{...process.env,AWS_PROFILE:'adaptive-rho-deploy',ADAPTIVE_RHO_ACCOUNT_ID:'000000000000',AWS_EC2_METADATA_DISABLED:'true'}});}
    catch(e:any){failed=true;assert.equal(e.status,1);const report=JSON.parse(e.stderr.trim());assert.equal(report.errorName,'AssertionError');}
    assert.equal(failed,true);
  }
});
