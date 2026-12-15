import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';

// Recorded R3 templates, not a claim of fresh AWS state or a new deployment.
function template(plane:string){return JSON.parse(readFileSync(resolve(__dirname,
 '../../artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/'+plane+'.redacted.json'),'utf8'));}
test('recorded scientific logs have finite retention and workflow logs omit payloads',()=>{
 let groups=0,workflows=0;
 for(const plane of ['ExecutionPlane','ControlPlane'])for(const [id,r]of Object.entries(template(plane).Resources)as [string,any][]){
  if(!id.startsWith('ScientificV2'))continue;
  if(r.Type==='AWS::Logs::LogGroup'){
   assert([7,14].includes(r.Properties.RetentionInDays));groups++;
  }
  if(r.Type==='AWS::StepFunctions::StateMachine'){
   assert.equal(r.Properties.LoggingConfiguration.IncludeExecutionData,false);
   assert(['OFF','ERROR'].includes(r.Properties.LoggingConfiguration.Level));workflows++;
  }
 }
 assert(groups>=13);assert.equal(workflows,4);
});
test('recorded artifact lifecycle does not delete current scientific results after thirty days',()=>{
 const buckets=Object.values(template('ControlPlane').Resources).filter((r:any)=>r.Type==='AWS::S3::Bucket')as any[];
 assert.equal(buckets.length,1);const p=buckets[0].Properties;
 assert.equal(p.VersioningConfiguration.Status,'Enabled');
 assert.equal(p.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm,'AES256');
 const rules=p.LifecycleConfiguration.Rules;
 const currentExpiry=rules.filter((r:any)=>r.Status==='Enabled'&&(r.ExpirationInDays!==undefined||r.ExpirationDate!==undefined));
 assert.equal(currentExpiry.length,1);assert.equal(currentExpiry[0].Prefix,'temporary/');assert.equal(currentExpiry[0].ExpirationInDays,30);
 assert(rules.some((r:any)=>r.Status==='Enabled'&&!r.Prefix&&r.NoncurrentVersionExpiration?.NoncurrentDays===30));
});
