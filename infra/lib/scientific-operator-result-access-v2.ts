import assert from 'node:assert/strict';
import type {ScientificOperatorPlanV2} from './scientific-operator-sequence-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';

/** IAM returns one aggregate per action with ResourceSpecificResults. Accept
 * the older per-resource form too, but require exactly every requested ARN.
 * https://docs.aws.amazon.com/IAM/latest/APIReference/API_EvaluationResult.html */
export function assertScientificResultReadSimulationV2(result:any,resources:readonly string[]){
 assert(Array.isArray(result.EvaluationResults)&&result.EvaluationResults.length>0,'missing result-read evaluations');
 assert.equal(new Set(resources).size,resources.length,'duplicate requested resources');
 const evaluated:any[]=[];
 for(const action of result.EvaluationResults){
  assert.equal(action.EvalActionName,'s3:GetObjectVersion');assert.equal(action.EvalDecision,'allowed','result-read aggregate denied');
  assert(!action.MissingContextValues?.length,'result-read aggregate context missing');
  if(action.ResourceSpecificResults!==undefined){
   assert(Array.isArray(action.ResourceSpecificResults)&&action.ResourceSpecificResults.length>0,'empty resource-specific evidence');
   evaluated.push(...action.ResourceSpecificResults.map((r:any)=>({resource:r.EvalResourceName,decision:r.EvalResourceDecision,missing:r.MissingContextValues})));
  }else evaluated.push({resource:action.EvalResourceName,decision:action.EvalDecision,missing:action.MissingContextValues});
 }
 assert.equal(evaluated.length,resources.length,'result-read simulation coverage');
 for(const resource of resources){const rows=evaluated.filter(r=>r.resource===resource);assert.equal(rows.length,1,'result-read simulation identity');
  assert(rows[0].decision==='allowed'&&!rows[0].missing?.length,`result version-read scope not ready: ${resource}: ${rows[0].decision}`);
 }
}

/** Simulate version reads before funding. The hash-shaped object is only a
 * policy-scope probe; no claim that the object exists or is accepted evidence. */
export async function assertScientificResultReadAccessV2(plan:ScientificOperatorPlanV2,read:(args:string[])=>Promise<any>){
 const grant=plan.budget.launch,account=grant.controllerArn.split(':')[4];
 assert.match(account,/^\d{12}$/);assert.match(grant.campaignId,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert.match(grant.configurationHash,/^sha256:[a-f0-9]{64}$/);
 const resources=scientificStagesV2.flatMap(stage=>{
  const prefix=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1/jobs/v2/${stage}/${grant.campaignId}/${grant.configurationHash.slice(7)}/`;
  return [prefix+'manifest.json',prefix+'objects/'+'0'.repeat(64)];
 });
 const result=await read(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,
  '--action-names','s3:GetObjectVersion','--resource-arns',...resources,'--context-entries',JSON.stringify([{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'}])]);
 assertScientificResultReadSimulationV2(result,resources);
}
