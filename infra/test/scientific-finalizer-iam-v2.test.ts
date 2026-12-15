import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizerIamV2} from '../lib/scientific-finalizer-iam-v2.js';
test('finalizer policy separates result writes from immutable grant authority',()=>{
 const p=finalizerIamV2('000000000000','v2-iam','sha256:'+'a'.repeat(64),'arn:aws:lambda:us-east-1:000000000000:function:validator:2');
 const write:any=p.Statement.find(s=>s.Sid==='WriteScientificResultsOnly');
 assert.deepEqual(write.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],['SCIENTIFIC_CAMPAIGN#v2-iam']);
 const deny:any=p.Statement.find(s=>s.Sid==='NeverRewritePrepaidGrant');assert.equal(deny.Effect,'Deny');
 assert.deepEqual(deny.Condition['ForAnyValue:StringEquals']['dynamodb:LeadingKeys'],['SCIENTIFIC_VALIDATOR_GRANT#v2-iam']);
 const allow=p.Statement.filter(s=>s.Effect==='Allow').flatMap(s=>s.Action);
 assert.ok(!allow.some(a=>/RunTask|StopTask|StartExecution|DeleteItem|iam:|PutObject/.test(a)));
 assert.equal(p.Statement.filter(s=>s.Resource==='*').length,1);
});
