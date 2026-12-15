import test from 'node:test';import assert from 'node:assert/strict';
import {assertScientificResultReadAccessV2,assertScientificResultReadSimulationV2} from '../lib/scientific-operator-result-access-v2.js';
import type {ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
const plan={budget:{launch:{campaignId:'v2-scoped-fixture',configurationHash:'sha256:'+'a'.repeat(64),controllerArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-controller:4'}}} as ScientificOperatorPlanV2;
const results=(args:string[])=>args.slice(args.indexOf('--resource-arns')+1,args.indexOf('--context-entries')).map(resource=>({EvalResourceName:resource,EvalActionName:'s3:GetObjectVersion',EvalDecision:'allowed',MissingContextValues:[]}));
test('preflight result read gate simulates exactly six manifest and object scopes without S3 access',async()=>{
 let calls=0;await assertScientificResultReadAccessV2(plan,async args=>{calls++;assert.deepEqual(args.slice(0,2),['iam','simulate-principal-policy']);const rows=results(args);assert.equal(rows.length,12);
  assert(rows.every(r=>r.EvalResourceName.includes('/v2-scoped-fixture/'+'a'.repeat(64)+'/')));assert.equal(rows.filter(r=>r.EvalResourceName.endsWith('manifest.json')).length,6);return {EvaluationResults:rows};});assert.equal(calls,1);
});
test('current IAM aggregate shape verifies all twelve resource-specific decisions',async()=>{
 await assertScientificResultReadAccessV2(plan,async args=>({EvaluationResults:[{EvalActionName:'s3:GetObjectVersion',EvalDecision:'allowed',EvalResourceName:'arn:${Partition}:s3:::${BucketName}/${KeyName}',ResourceSpecificResults:results(args).map(r=>({EvalResourceName:r.EvalResourceName,EvalResourceDecision:r.EvalDecision}))}]}));
});
test('aggregate allow is insufficient without complete unique allowed resource evidence',()=>{
 const resources=['arn:aws:s3:::bucket/one','arn:aws:s3:::bucket/two'];
 const fixture=()=>({EvaluationResults:[{EvalActionName:'s3:GetObjectVersion',EvalDecision:'allowed',ResourceSpecificResults:resources.map(r=>({EvalResourceName:r,EvalResourceDecision:'allowed',MissingContextValues:[] as string[]}))}]});
 for(const variant of ['missing','duplicate','denied','context','aggregate-denied','wrong-action']){
  const value=fixture(),action=value.EvaluationResults[0],rows=action.ResourceSpecificResults;
  if(variant==='missing')rows.pop();if(variant==='duplicate')rows[1]=rows[0];if(variant==='denied')rows[0].EvalResourceDecision='implicitDeny';if(variant==='context')rows[0].MissingContextValues.push('aws:RequestedRegion');if(variant==='aggregate-denied')action.EvalDecision='explicitDeny';if(variant==='wrong-action')action.EvalActionName='s3:GetObject';
  assert.throws(()=>assertScientificResultReadSimulationV2(value,resources));
 }
});
test('denied, missing and malformed output-read evidence fail before any subsequent operation',async()=>{
 for(const failure of ['denied','missing','duplicate','context']){
  let calls=0;await assert.rejects(assertScientificResultReadAccessV2(plan,async args=>{calls++;const rows=results(args);
   if(failure==='denied')rows[0].EvalDecision='implicitDeny';if(failure==='missing')rows.pop();if(failure==='duplicate')rows[0]=rows[1];if(failure==='context')(rows[0].MissingContextValues as string[]).push('aws:RequestedRegion');return {EvaluationResults:rows};}));assert.equal(calls,1);
 }
});
