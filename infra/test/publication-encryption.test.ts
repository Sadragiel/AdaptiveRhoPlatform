import {test} from 'node:test';import assert from 'node:assert/strict';
import {inspectPublicationEncryption} from '../scripts/support/publication-encryption.js';
const response=(algorithm:string,key?:string)=>({ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:algorithm,...(key?{KMSMasterKeyID:key}:{})}}]}});
test('preserves separate existing artifact and bootstrap encryption modes',()=>{
 assert.equal(inspectPublicationEncryption('artifact',response('AES256')).algorithm,'AES256');
 assert.equal(inspectPublicationEncryption('cdk',response('aws:kms')).customerManagedKey,false);
 assert.equal(inspectPublicationEncryption('cdk',response('aws:kms','alias/aws/s3')).changed,false);
});
test('unexpected or custom KMS configuration fails closed',()=>{
 assert.throws(()=>inspectPublicationEncryption('cdk',response('AES256')));
 assert.throws(()=>inspectPublicationEncryption('artifact',response('aws:kms')));
 assert.throws(()=>inspectPublicationEncryption('cdk',response('aws:kms','alias/custom')));
 assert.throws(()=>inspectPublicationEncryption('cdk',{}));
});
