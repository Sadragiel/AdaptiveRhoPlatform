import test from 'node:test';import assert from 'node:assert/strict';
import {pairedImageDisposition,assertImmutablePairRepository,assertPairPolicySimulation} from '../scripts/support/adaptive-pair-publication.js';
const tag='step14b-adaptive-policy-host-'+'a'.repeat(32),digest='sha256:'+'b'.repeat(64),record={imageTag:tag,imageDigest:digest};
test('only explicitly publishing mode permits a single absent-tag push',()=>{
 assert.equal(pairedImageDisposition([],tag,digest,false,'preflight'),'absent');assert.equal(pairedImageDisposition([],tag,digest,false,'publish'),'push-once');
 assert.throws(()=>pairedImageDisposition([],tag,digest,false,'verify'));
});
test('uncertain absent tag blocks every mode; exact existing image is read-only adoption',()=>{
 for(const mode of ['preflight','publish','verify'] as const){assert.throws(()=>pairedImageDisposition([],tag,digest,true,mode));
  assert.equal(pairedImageDisposition([record],tag,digest,true,mode),'readback');}
});
test('different or duplicate tag is never overwritten/adopted',()=>{
 for(const mode of ['preflight','publish','verify'] as const){assert.throws(()=>pairedImageDisposition([{...record,imageDigest:'sha256:'+'c'.repeat(64)}],tag,digest,false,mode));
  assert.throws(()=>pairedImageDisposition([record,record],tag,digest,false,mode));}
});
test('repository must be exact dev region/account and entirely immutable',()=>{
 const account='000000000000',r={registryId:account,repositoryName:'adaptive-rho-dev-workers',repositoryArn:`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`,
  repositoryUri:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers`,imageTagMutability:'IMMUTABLE'};assertImmutablePairRepository(r,account);
 for(const bad of [{...r,imageTagMutability:'MUTABLE'},{...r,imageTagMutabilityExclusionFilters:[{filter:'*'}]},{...r,registryId:'111111111111'},{...r,repositoryName:'other'}])assert.throws(()=>assertImmutablePairRepository(bad,account));
});
test('policy simulation must cover every action without missing context or pagination',()=>{
 const actions=['ecr:PutImage','ecr:UploadLayerPart'],s={EvaluationResults:actions.map(EvalActionName=>({EvalActionName,EvalDecision:'allowed',MissingContextValues:[]}))};assertPairPolicySimulation(s,actions);
 for(const change of [(v:any)=>v.IsTruncated=true,(v:any)=>v.EvaluationResults.pop(),(v:any)=>v.EvaluationResults[0].EvalDecision='implicitDeny',
  (v:any)=>v.EvaluationResults[0].MissingContextValues=['aws:ResourceTag/Project'],(v:any)=>v.EvaluationResults[0].EvalActionName='unknown']){
  const v=structuredClone(s);change(v);assert.throws(()=>assertPairPolicySimulation(v,actions));}
});
