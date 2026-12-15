import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve,join} from 'node:path';
const root=resolve(__dirname,'../..');const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
const base=read('docs/aws/step14b-observer-repair-inspection-policy.proposed.json');
const capture=read('artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/preflight-inspection-policy-76c02cfc-a7d5-4139-8261-e48607870425-2.json');
const proposed=read('docs/aws/step14b-observer-repaired-result-read-policy.proposed.json');
test('result-read proposal preserves the captured default policy and adds only GetObjectVersion',()=>{
 assert.deepEqual(base,capture.checks.find((c:any)=>c.label==='active-inspection-policy').value.version.Document);
 assert.deepEqual(proposed.Statement.slice(0,3),base.Statement);assert.equal(proposed.Statement.length,4);
 assert.equal(proposed.Statement[3].Action,'s3:GetObjectVersion');assert.equal(proposed.Statement[3].Effect,'Allow');
 assert.deepEqual(proposed.Statement[3].Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1'}});
});
test('read scope covers exactly six current campaign/config manifests and content-addressed objects',()=>{
 const config='41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e';
 const expected=['generation','evaluation','training','selection','execution','reduction'].flatMap(stage=>{
  const prefix=`arn:aws:s3:::adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1/jobs/v2/${stage}/v2-74484543a86f468d9a9264ac4884a266/${config}/`;
  return [prefix+'manifest.json',prefix+'objects/*'];
 });assert.deepEqual(proposed.Statement[3].Resource,expected);
 assert.equal(JSON.stringify(proposed).replaceAll('<ACCOUNT_ID>','000000000000').length,4200);
});
