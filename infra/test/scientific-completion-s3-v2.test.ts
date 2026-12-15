import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {scientificCompletionS3V2} from '../lib/scientific-completion-s3-v2.js';
import {scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
const scope={account:'000000000000',campaignId:'v2-read',configurationHash:'sha256:'+'a'.repeat(64)},key=scientificWorkKeyV2(scope.campaignId,scope.configurationHash,'generation')+'/manifest.json';
const config={maxAttempts:async()=>1,region:async()=>'us-east-1'};
test('discovered version is used even if latest could change',async()=>{
 const commands:any[]=[];const client:any={config,send:async(c:any)=>{commands.push(c.input);return commands.length===1?
 {VersionId:'fixed',ContentLength:2}:{VersionId:'fixed',ContentLength:2,Body:Readable.from([Buffer.from('{}')])};}};
 const r=await scientificCompletionS3V2(client,scope)(key,new AbortController().signal);
 assert.equal(r?.version,'fixed');assert.equal(r?.bytes.toString(),'{}');assert.equal(commands[1].VersionId,'fixed');
 assert.equal(commands[1].ExpectedBucketOwner,scope.account);
});
test('only explicit 404 is pending; permission failure propagates',async()=>{
 const denied=Object.assign(Error('denied'),{name:'AccessDenied',$metadata:{httpStatusCode:403}});
 const client:any={config,send:async()=>{throw denied;}};
 await assert.rejects(scientificCompletionS3V2(client,scope)(key,new AbortController().signal),e=>e===denied);
 client.send=async()=>{throw {name:'NotFound',$metadata:{httpStatusCode:404}};};
 assert.equal(await scientificCompletionS3V2(client,scope)(key,new AbortController().signal),null);
});
test('oversized streams, mutable versions and out-of-scope keys are rejected',async()=>{
 let n=0;const client:any={config,send:async()=>++n===1?{VersionId:'fixed',ContentLength:2}:
 {VersionId:'fixed',ContentLength:2,Body:Readable.from([Buffer.from('too big')])}};
 const read=scientificCompletionS3V2(client,scope);
 await assert.rejects(read(key,new AbortController().signal),/bound/);
 n=0;await assert.rejects(read('other',new AbortController().signal),/outside/);assert.equal(n,0);
 client.send=async()=>({VersionId:'null',ContentLength:2});await assert.rejects(read(key,new AbortController().signal),/immutable/);
});
