import test from 'node:test';import assert from 'node:assert/strict';import {encodePilotExecutionEnvelope,decodePilotExecutionEnvelope,pilotExecutionShardObjectKey} from '../lib/pilot-execution-envelope.js';
const h='sha256:'+'a'.repeat(64),identity:any={campaign:'v2-pilot',configurationHash:h,attempt:'execution-0',taskArn:'arn:aws:ecs:us-east-1:123456789012:task/adaptive-rho-dev-execution/'+'b'.repeat(32),shard:0};
test('pilot execution envelope binds shard and immutable output references',()=>{const f:any={path:'manifest.json',key:`jobs/v2/execution/v2-pilot/${'a'.repeat(64)}/objects/${'c'.repeat(64)}`,version_id:'v1',sha256:'sha256:'+'c'.repeat(64),bytes:3};const b=encodePilotExecutionEnvelope(identity,h,h,[f]);assert.equal(decodePilotExecutionEnvelope(b,identity).files.length,1);assert.throws(()=>decodePilotExecutionEnvelope(b,{...identity,shard:1}));});

test('guarded pilot shard files are disjoint and reject another shard or an unscoped key',()=>{
 const sha256='sha256:'+'c'.repeat(64);
 const shard0=pilotExecutionShardObjectKey(identity,sha256);
 const shard1=pilotExecutionShardObjectKey({...identity,shard:1},sha256);
 assert.notEqual(shard0,shard1);
 const file={path:'manifest.json',key:shard0,version_id:'v1',sha256,bytes:3};
 const encoded=encodePilotExecutionEnvelope(identity,h,h,[file],true);
 assert.equal(decodePilotExecutionEnvelope(encoded,identity,true).schema_version,'pilot-execution-envelope.2');
 assert.throws(()=>encodePilotExecutionEnvelope(identity,h,h,[{...file,key:shard1}],true),/file key/);
 const legacy=encodePilotExecutionEnvelope(identity,h,h,[{...file,key:shard0.replace('/shard-0','')}]);
 assert.throws(()=>decodePilotExecutionEnvelope(legacy,identity,true),/envelope mismatch/);
});
