import test from 'node:test';
import assert from 'node:assert/strict';
import {validatorResourcesV2,addValidatorResourcesV2} from '../lib/scientific-validator-resources-v2.js';
const hash='sha256:'+'a'.repeat(64);
const input={account:'000000000000',campaignId:'v2-deploy',configurationHash:hash,scopeHash:hash,imageDigest:hash,timeoutSeconds:60};
test('validator has four isolated resources and pinned image/scope without invocation route',()=>{
 const r=validatorResourcesV2(input),f=r.ScientificV2ValidatorFunction.Properties;
 assert.equal(Object.keys(r).length,4);assert.equal(f.MemorySize,2048);assert.equal(f.ReservedConcurrentExecutions,1);
 assert.equal(f.Code.ImageUri,`000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hash}`);
 assert.equal(f.Environment.Variables.VALIDATOR_CODE_HASH,hash);assert.equal(f.Environment.Variables.VALIDATOR_SCOPE_HASH,hash);
 const statements=r.ScientificV2ValidatorRole.Properties.Policies[0].PolicyDocument.Statement;
 assert.deepEqual(statements.flatMap(s=>s.Action),['s3:GetObjectVersion','logs:CreateLogStream','logs:PutLogEvents']);
 assert.equal(statements[0].Resource.length,6);
 assert.ok((statements[0].Resource as string[]).every(p=>p.includes('/v2-deploy/')&&p.includes(hash.slice(7))));
 assert.ok(!JSON.stringify(r).includes('AWS::Lambda::Permission'));
 assert.ok(!JSON.stringify(r).includes('AWS::Lambda::EventSourceMapping'));
});
test('invalid identity, mutable image and timeout fail before template mutation',()=>{
 for(const patch of [{account:'bad'},{campaignId:'../other'},{imageDigest:'latest'},{scopeHash:'bad'},
  {configurationHash:'bad'},{timeoutSeconds:0},{timeoutSeconds:601},{timeoutSeconds:1.5}])
  assert.throws(()=>validatorResourcesV2({...input,...patch}));
});
test('add-only integration preserves every baseline property and refuses overwrite',()=>{
 const baseline={Resources:{Existing:{Type:'Test',Properties:{Keep:['x']}}},Outputs:{Keep:{Value:'unchanged'}}};
 const before=JSON.stringify(baseline),result=addValidatorResourcesV2(baseline,input);
 assert.equal(JSON.stringify(baseline),before);assert.deepEqual(result.Resources.Existing,baseline.Resources.Existing);
 assert.deepEqual(result.Outputs,baseline.Outputs);assert.equal(Object.keys(result.Resources).length,5);
 assert.throws(()=>addValidatorResourcesV2(result,input));
});
