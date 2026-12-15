import {test} from 'node:test';
import assert from 'node:assert/strict';
import {finalizerCodeUpdateV2} from '../lib/scientific-finalizer-code-update-v2.js';
import {finalizerResourcesV2,type FinalizerDeploymentV2} from '../lib/scientific-finalizer-resources-v2.js';
import {readFileSync} from 'node:fs';
const p=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-deployment-proposal.json','utf8'));
const oldZip=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-zip-publication.json','utf8'));
const newZip=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-envelope-zip-publication.json','utf8'));
const input=(z:any):FinalizerDeploymentV2=>({account:'000000000000',campaignId:p.campaign_id,configurationHash:p.configuration_hash,scopeHash:p.scope_hash,pin:{functionArn:p.validator_arn_template.replace('<ACCOUNT_ID>','000000000000'),codeHash:p.validator_code_hash},timeoutSeconds:120,code:{bucket:'cdk-hnb659fds-assets-000000000000-us-east-1',key:z.key,versionId:z.version_id,sha256Base64:z.checksum_sha256_base64}});
test('code-only update preserves old version, IAM, settings and unrelated resources',()=>{
 const previous=input(oldZip),next=input(newZip),baseline={Description:'preserve',Resources:{...finalizerResourcesV2(previous),Other:{Type:'Test'}}};
 const snapshot=structuredClone(baseline),r=finalizerCodeUpdateV2(baseline,previous,next);
 assert.deepEqual(baseline,snapshot);
 assert.deepEqual(r.template.Resources.ScientificV2FinalizerVersion,baseline.Resources.ScientificV2FinalizerVersion);
 delete r.template.Resources[r.versionLogicalId];
 r.template.Resources.ScientificV2FinalizerFunction.Properties.Code=baseline.Resources.ScientificV2FinalizerFunction.Properties.Code;
 assert.deepEqual(r.template,baseline);
});
test('configuration drift, wrong baseline, repeated version and wrong hash reject',()=>{
 const previous=input(oldZip),next=input(newZip),b={Resources:finalizerResourcesV2(previous)};
 assert.throws(()=>finalizerCodeUpdateV2(b,previous,{...next,timeoutSeconds:121}));
 assert.throws(()=>finalizerCodeUpdateV2({Resources:{}},previous,next));
 assert.throws(()=>finalizerCodeUpdateV2(b,previous,previous));
 const r=finalizerCodeUpdateV2(b,previous,next);assert.throws(()=>finalizerCodeUpdateV2(r.template,previous,next));
 assert.throws(()=>finalizerCodeUpdateV2(b,previous,{...next,code:{...next.code,key:previous.code.key}}));
});
