
import test from 'node:test';
import assert from 'node:assert/strict';
import {GetObjectCommand,type S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {pilotExecutionAggregateReadyKeyV2,pilotExecutionAggregateReadyV2,readPilotExecutionAggregateReadyV2}
 from '../lib/scientific-pilot-aggregate-ready-v2.js';
import {readScientificCompletionManifestVersionV2} from '../lib/scientific-completion-s3-v2.js';
const account='000000000000',campaign='v2-pilot-fixture',configurationHash='sha256:'+'4'.repeat(64);
const scope={account,campaignId:campaign,configurationHash},bytes=Buffer.from('exact aggregate manifest');
const artifact={stage:'execution' as const,experiment_id:campaign,configuration_hash:configurationHash,
 key:'jobs/v2/execution/'+campaign+'/'+configurationHash.slice(7)+'/manifest.json',
 version_id:'manifest-version-one',sha256:contentHash(bytes)};
const row={...pilotExecutionAggregateReadyKeyV2(campaign),...pilotExecutionAggregateReadyV2(artifact,campaign,configurationHash),
 input_hash:configurationHash,grant_hash:configurationHash};

test('pilot aggregate readiness preserves exact key, version, canonical bytes and digest',()=>{
 assert.deepEqual(readPilotExecutionAggregateReadyV2(row,campaign,configurationHash),artifact);
 for(const drift of [{...row,digest:configurationHash},{...row,pk:'SCIENTIFIC_CAMPAIGN#foreign'},
  {...row,canonical:row.canonical.replace(artifact.version_id,'other-version')},{...row,extra:true}]){
  assert.throws(()=>readPilotExecutionAggregateReadyV2(drift,campaign,configurationHash));
 }
});

test('ready manifest uses one version-pinned Get, checks integrity and propagates forbidden',async()=>{
 const seen:unknown[]=[];
 let forbidden=false,drift=false;
 const s3={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},
  async send(cmd:GetObjectCommand){
   assert(cmd instanceof GetObjectCommand);seen.push(cmd.input);
   if(forbidden)throw Object.assign(Error('Forbidden'),{$metadata:{httpStatusCode:403}});
   return {VersionId:artifact.version_id,ContentLength:bytes.length,Body:(async function*(){yield drift?Buffer.alloc(bytes.length):bytes;})()};
  }} as unknown as S3Client;
 const get=()=>readScientificCompletionManifestVersionV2(s3,scope,artifact,new AbortController().signal);
 assert.deepEqual(await get(),{version:artifact.version_id,bytes});
 assert.deepEqual(seen,[{Bucket:'adaptive-rho-dev-artifacts-'+account+'-us-east-1',Key:artifact.key,
  VersionId:artifact.version_id,ExpectedBucketOwner:account}]);
 drift=true;
 await assert.rejects(get(),/digest mismatch/);
 forbidden=true;
 await assert.rejects(get(),/Forbidden/);
});
