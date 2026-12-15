import assert from 'node:assert/strict';
/** Read-only validation of EXISTING encryption, never an encryption change.
 * The saved CDK bootstrap uses aws:kms with AWS_MANAGED_KEY/no custom key,
 * whereas the dev artifact bucket uses AES256. With no KMS key specified,
 * S3 uses aws/s3: https://docs.aws.amazon.com/AmazonS3/latest/API/API_ServerSideEncryptionByDefault.html */
export function inspectPublicationEncryption(scope:'artifact'|'cdk',response:any){
 const rules=response?.ServerSideEncryptionConfiguration?.Rules;
 assert(Array.isArray(rules)&&rules.length===1,'unexpected encryption rules');
 const rule=rules[0].ApplyServerSideEncryptionByDefault;
 assert.equal(rule?.SSEAlgorithm,scope==='artifact'?'AES256':'aws:kms');
 if(scope==='artifact')assert(rule.KMSMasterKeyID===undefined);
 else assert(rule.KMSMasterKeyID===undefined||rule.KMSMasterKeyID==='alias/aws/s3','unreviewed custom/resolved KMS key; inspect before publication');
 return{scope,algorithm:rule.SSEAlgorithm,customerManagedKey:false,changed:false};
}
