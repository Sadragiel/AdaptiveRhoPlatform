import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizerResourcesV2,addFinalizerResourcesV2} from '../lib/scientific-finalizer-resources-v2.js';
import {readFileSync} from 'node:fs';
const h='a'.repeat(64),input={account:'000000000000',campaignId:'v2-deploy',configurationHash:'sha256:'+h,scopeHash:'sha256:'+h,
 pin:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:'sha256:'+h},timeoutSeconds:120,
 code:{bucket:'cdk-hnb659fds-assets-000000000000-us-east-1',key:`scientific-v2/finalizer/${h}.zip`,versionId:'one',sha256Base64:Buffer.from(h,'hex').toString('base64')}};
test('composition preserves baseline and rejects collisions without mutation',()=>{
 const baseline={Resources:{Existing:{Type:'AWS::S3::Bucket'}},Outputs:{Keep:{Value:'unchanged'}}};
 const before=structuredClone(baseline),next=addFinalizerResourcesV2(baseline,input);
 assert.deepEqual(baseline,before);assert.deepEqual(next.Resources.Existing,before.Resources.Existing);
 assert.deepEqual(next.Outputs,before.Outputs);assert.equal(Object.keys(next.Resources).length,5);
 assert.throws(()=>addFinalizerResourcesV2(next,input),/already exists/);
 for(const bad of [{},{Resources:[]},{Resources:null}])assert.throws(()=>addFinalizerResourcesV2(bad,input));
});
test('deployment proposal binds observed validator and immutable published ZIP',()=>{
 const p=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-deployment-proposal.json','utf8'));
 const zip=JSON.parse(readFileSync('../'+p.zip_receipt,'utf8'));
 const v=JSON.parse(readFileSync('../docs/aws/step14b-validator-cloud-preparation.json','utf8'));
 assert.equal(p.scope_hash,v.scopeHash);assert.equal(p.configuration_hash,v.configurationHash);
 assert.equal(p.campaign_id,v.campaign);assert.equal(p.validator_code_hash,v.imageManifestDigest);
 const r=finalizerResourcesV2({account:input.account,campaignId:p.campaign_id,configurationHash:p.configuration_hash,
  scopeHash:p.scope_hash,pin:{functionArn:p.validator_arn_template.replace('<ACCOUNT_ID>',input.account),codeHash:p.validator_code_hash},
  timeoutSeconds:p.timeout_seconds,code:{bucket:zip.bucket_template.replace('<ACCOUNT_ID>',input.account),key:zip.key,
   versionId:zip.version_id,sha256Base64:zip.checksum_sha256_base64}});
 assert.deepEqual(Object.keys(r).sort(),[...p.new_resources].sort());
 assert.equal(r.ScientificV2FinalizerFunction.Properties.ReservedConcurrentExecutions,p.reserved_concurrency);
 const policy=r.ScientificV2FinalizerRole.Properties.Policies[0].PolicyDocument;
 assert.equal(policy.Statement.find(s=>s.Sid==='InvokePinnedValidator')!.Resource,
  p.validator_arn_template.replace('<ACCOUNT_ID>',input.account));
 assert.equal(p.prepare_authorized,false);assert.equal(p.execute_authorized,false);assert.equal(p.invoke_authorized,false);
});
test('four isolated resources pin source/version and contain no launch trigger',()=>{
 const r=finalizerResourcesV2(input),f=r.ScientificV2FinalizerFunction.Properties;
 assert.equal(Object.keys(r).length,4);assert.equal(f.ReservedConcurrentExecutions,1);assert.equal(f.MemorySize,512);
 assert.equal(f.Code.S3ObjectVersion,'one');assert.equal(r.ScientificV2FinalizerVersion.Properties.CodeSha256,input.code.sha256Base64);
 const pins=JSON.parse(f.Environment.Variables.SCIENTIFIC_FINALIZER_PINS);
 assert.equal(pins.grantHash,undefined);assert.equal(pins.functionArn,undefined);assert.deepEqual(pins.pin,input.pin);
 assert.ok(!JSON.stringify(r).includes('AWS::Lambda::EventSourceMapping'));
});
test('mutable/cross-bucket artifacts and mismatched hashes fail before synthesis',()=>{
 for(const code of [{...input.code,versionId:'null'},{...input.code,bucket:'other'},
  {...input.code,key:`scientific-v2/finalizer/${'b'.repeat(64)}.zip`}, {...input.code,sha256Base64:'AAAA'}])
  assert.throws(()=>finalizerResourcesV2({...input,code}));
 assert.throws(()=>finalizerResourcesV2({...input,timeoutSeconds:901}));
});
