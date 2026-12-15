import test from 'node:test';
import assert from 'node:assert/strict';
import {scientificRuntimeResourcesV2} from '../lib/scientific-runtime-resources-v2.js';
import {renewScientificWorkerIam,scientificWorkerIamLogicalIds} from '../lib/scientific-worker-iam-renewal.js';

const account='000000000000';
const boundary=(campaign:string,configurationHash:string)=>({
  campaign,configurationHash,codeRevision:'6d7b466af25e52d419254740b9fa75e9983b02d9',
  assemblyHash:'1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a',
  curveId:'curve',subgroupId:'subgroup',schemaVersion:'v2',experimentId:campaign,
  tableName:'adaptive-rho-dev-control-metadata',bucketName:`adaptive-rho-dev-artifacts-${account}-us-east-1`,
  queueUrl:'https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-dp',
});

test('worker IAM renewal changes all six campaign policies and preserves identities and execution DP scope',()=>{
  const before={Resources:scientificRuntimeResourcesV2(account,boundary('v2-old-campaign','sha256:'+'1'.repeat(64)))};
  const oldExecution=structuredClone(before.Resources.ScientificV2ExecutionRole.Properties.Policies[0].PolicyDocument.Statement.at(-1));
  const result=renewScientificWorkerIam(before,account,'v2-new-campaign','sha256:'+'2'.repeat(64));
  assert.deepEqual([...result.modifiedLogicalIds].sort(),[...scientificWorkerIamLogicalIds].sort());
  assert.deepEqual(before.Resources.ScientificV2GenerationRole.Properties,
    scientificRuntimeResourcesV2(account,boundary('v2-old-campaign','sha256:'+'1'.repeat(64))).ScientificV2GenerationRole.Properties);
  for(const id of scientificWorkerIamLogicalIds){
    const oldRole=before.Resources[id],nextRole=result.template.Resources[id];
    assert.equal(nextRole.Properties.RoleName,oldRole.Properties.RoleName);
    assert.deepEqual(nextRole.Properties.AssumeRolePolicyDocument,oldRole.Properties.AssumeRolePolicyDocument);
    assert.match(JSON.stringify(nextRole.Properties.Policies[0].PolicyDocument),/v2-new-campaign/);
    assert.doesNotMatch(JSON.stringify(nextRole.Properties.Policies[0].PolicyDocument),/v2-old-campaign/);
  }
  const newExecution=result.template.Resources.ScientificV2ExecutionRole.Properties.Policies[0].PolicyDocument.Statement.at(-1);
  assert.equal(newExecution.Sid,oldExecution.Sid);
  assert.deepEqual({...newExecution,Condition:{...newExecution.Condition,'ForAllValues:StringLike':undefined}},
    {...oldExecution,Condition:{...oldExecution.Condition,'ForAllValues:StringLike':undefined}});
  assert.match(JSON.stringify(newExecution),/v2-new-campaign/);
});

test('worker IAM renewal fails closed on missing, ambiguous, or unrelated policy effects',()=>{
  const base={Resources:scientificRuntimeResourcesV2(account,boundary('v2-old-campaign','sha256:'+'1'.repeat(64)))};
  for(const mutate of [
    (value:any)=>delete value.Resources.ScientificV2GenerationRole,
    (value:any)=>value.Resources.ScientificV2GenerationRole.Properties.Policies.push(
      structuredClone(value.Resources.ScientificV2GenerationRole.Properties.Policies[0])),
    (value:any)=>value.Resources.ScientificV2GenerationRole.Properties.Policies[0].PolicyDocument.Statement.push(
      {Sid:'Unrelated',Effect:'Allow',Action:'s3:*',Resource:'*'}),
    (value:any)=>value.Resources.ScientificV2ExecutionRole.Properties.Policies[0].PolicyDocument.Statement=
      value.Resources.ScientificV2ExecutionRole.Properties.Policies[0].PolicyDocument.Statement.slice(0,4),
  ]){
    const changed=structuredClone(base);mutate(changed);
    assert.throws(()=>renewScientificWorkerIam(changed,account,'v2-new-campaign','sha256:'+'2'.repeat(64)));
  }
});
