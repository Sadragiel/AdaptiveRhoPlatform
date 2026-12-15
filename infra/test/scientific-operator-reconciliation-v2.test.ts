import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {reconcileScientificOperatorV2} from '../lib/scientific-operator-reconciliation-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2,type ScientificOperatorPhaseV2} from '../lib/scientific-operator-sequence-v2.js';
function fixture(statuses:Record<string,'absent'|'pending'|'verified'>){
 const c=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:'reconciliation-fixture',reviewedCostEvidenceHash:'sha256:'+'a'.repeat(64),reviewedDeploymentEvidenceHash:'sha256:'+'b'.repeat(64),budget:{envelope:c.envelope,rates:c.rates,validator:c.validator,launch:c.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000}};
 const clock=()=>c.grant.deadline-72000;
 const journal={campaign:c.grant.campaignId,planHash:inspectScientificOperatorPlanV2(plan,clock()).planHash,status:async(s:ScientificOperatorPhaseV2)=>statuses[s]??'absent',claim:async()=>{throw Error('no writes');},acknowledge:async()=>{throw Error('no writes');}};
 return {plan,clock,journal};
}
test('pending intent can be read-confirmed but never auto-acknowledged or authorized',async()=>{
 const f=fixture({register:'verified','fund-validator-observer':'pending'}),calls:string[]=[];
 const r=await reconcileScientificOperatorV2(f.plan,f.journal,async(_,p)=>{calls.push(p);},f.clock);
 assert.deepEqual(calls,['register','fund-validator-observer']);assert.equal(r.pendingIntent,'fund-validator-observer');assert.equal(r.journalModified,false);assert.equal(r.mutationsAuthorized,false);
});
test('expired plan can reconcile evidence without authorizing writes',async()=>{
 const f=fixture({register:'pending'});
 const r=await reconcileScientificOperatorV2(f.plan,f.journal,async()=>{},()=>f.plan.budget.launch.deadline+86400);
 assert.equal(r.pendingIntent,'register');assert.equal(r.mutationsAuthorized,false);
});
test('verification failure stops subsequent reads and propagates AccessDenied',async()=>{
 const f=fixture({register:'verified','fund-validator-observer':'pending'}),calls:string[]=[];
 await assert.rejects(reconcileScientificOperatorV2(f.plan,f.journal,async(_,p)=>{calls.push(p);throw Error('AccessDenied');},f.clock),/AccessDenied/);assert.deepEqual(calls,['register']);
});
test('foreign or non-prefix journal cannot trigger remote verification',async()=>{
 for(const statuses of [{register:'pending','fund-validator-observer':'verified'},{'fund-launch':'verified'}] as Record<string,'pending'|'verified'>[]){const f=fixture(statuses);let reads=0;await assert.rejects(reconcileScientificOperatorV2(f.plan,f.journal,async()=>{reads++;},f.clock));assert.equal(reads,0);}
 const f=fixture({});f.journal.planHash='wrong';await assert.rejects(reconcileScientificOperatorV2(f.plan,f.journal,async()=>{throw Error('must not read');},f.clock),/identity/);
});
