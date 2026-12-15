import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectIamSimulationRows} from '../scripts/support/iam-simulation-rows.js';
const result=()=>({EvaluationResults:[{EvalActionName:'s3:GetBucketVersioning',EvalDecision:'implicitDeny',MissingContextValues:['unrelated'],ResourceSpecificResults:[
 {EvalResourceName:'artifact',EvalResourceDecision:'allowed'},
 {EvalResourceName:'cdk',EvalResourceDecision:'implicitDeny',MissingContextValues:['unrelated']},
]}]});
test('allowed resource does not inherit denied sibling context',()=>{
 const rows=inspectIamSimulationRows(result(),['s3:GetBucketVersioning'],['artifact','cdk']);
 assert.deepEqual(rows.map(r=>[r.decision,r.missing]),[['allowed',[]],['implicitDeny',['unrelated']]]);
});
test('single result preserves missing context and explicit denial',()=>{
 const rows=inspectIamSimulationRows({EvaluationResults:[{EvalActionName:'s3:PutObject',EvalResourceName:'key',EvalDecision:'explicitDeny',MissingContextValues:['s3:if-none-match']}]},['s3:PutObject'],['key']);
 assert.equal(rows[0].decision,'explicitDeny');assert.deepEqual(rows[0].missing,['s3:if-none-match']);
});
test('truncation, unexpected resources and duplicate pairs fail closed',()=>{
 assert.throws(()=>inspectIamSimulationRows({...result(),IsTruncated:true},['s3:GetBucketVersioning'],['artifact','cdk']));
 assert.throws(()=>inspectIamSimulationRows(result(),['s3:GetBucketVersioning'],['artifact','other']));
 const r=result();r.EvaluationResults[0].ResourceSpecificResults[1].EvalResourceName='artifact';
 assert.throws(()=>inspectIamSimulationRows(r,['s3:GetBucketVersioning'],['artifact','cdk']));
});
test('resource-specific missing context is not dropped',()=>{
 const r=result();r.EvaluationResults[0].ResourceSpecificResults[0].MissingContextValues=['required'];
 assert.deepEqual(inspectIamSimulationRows(r,['s3:GetBucketVersioning'],['artifact','cdk'])[0].missing,['required']);
});
