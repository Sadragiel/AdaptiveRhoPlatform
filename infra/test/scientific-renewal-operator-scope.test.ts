import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve,join} from 'node:path';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const before=load(join(dir,'operator/policy-scope-5d937220-2e09-4daa-8fac-490d72cb32ab.json')).version.PolicyVersion.Document;
const proposed=load(join(root,'docs/aws/step14b-campaign-renewal-operator-policy.proposed.json'));
test('proposed operator scope changes only exact campaign identity and three bounded cutoffs',()=>{
 const expected=JSON.parse(JSON.stringify(before).replaceAll('v2-2052a968de7945709eff79a559fd1fe0','v2-10cccdf1c1d745549aefe8e6aacc9d56').replaceAll('2026-09-16T11:43:59Z','2026-09-16T16:21:20Z'));
 assert.deepEqual(proposed,expected);
 for(let i=0;i<before.Statement.length;i++){
  assert.deepEqual(proposed.Statement[i].Action,before.Statement[i].Action);assert.deepEqual(proposed.Statement[i].Resource,before.Statement[i].Resource);
 }
 assert.deepEqual(proposed.Statement.at(-1),before.Statement.at(-1),'emergency-stop scope unchanged');
});
test('operator cutoff keeps frozen two-hour headroom and fits managed policy quota',()=>{
 const scope=load(join(dir,'deployment-recovery/scope.json'));
 const cutoffs=proposed.Statement.filter((s:any)=>s.Condition?.DateLessThan).map((s:any)=>s.Condition.DateLessThan['aws:CurrentTime']);assert.equal(cutoffs.length,3);
 for(const date of cutoffs)assert.equal(Date.parse(date)/1000,scope.deadline-7200);
 assert(JSON.stringify(proposed).replaceAll('<ACCOUNT_ID>','123456789012').length<6144);
 assert(!JSON.stringify(proposed).includes('v2-*'));
});
