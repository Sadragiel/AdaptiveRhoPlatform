import {test} from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveInboxExpectation} from '../lib/adaptive-inbox-reader.js';
import {inboxFixture} from './fixtures/adaptive-inbox.js';
import {hash} from './fixtures/adaptive-result.js';
test('strong cursor/sample reads preserve original bytes, with no write commands',async()=>{
 const x=await inboxFixture(),r=await x.read();assert.equal(r!.bootstrap.dispatch,JSON.stringify(x.f.d));assert.equal(r!.sample!.canonical,JSON.stringify(x.f.report));assert.equal(x.calls.length,2);
});
test('missing bootstrap or initial empty cursor is explicit pending, not invented metrics',async()=>{
 const x=await inboxFixture();x.rows.get('BOOTSTRAP').sequence=-1;assert.equal((await x.read())!.sample,null);assert.equal(x.calls.length,1);
 x.rows.clear();assert.equal(await x.read(),null);
});
for(const [name,change]of Object.entries<(x:Awaited<ReturnType<typeof inboxFixture>>)=>void>({
 digest:x=>x.rows.get('BOOTSTRAP').digest=hash('bad'),task:x=>x.rows.get('BOOTSTRAP').task_id+='other',dispatch:x=>x.rows.get('BOOTSTRAP').dispatch_hash=hash('bad'),
 bounds:x=>x.rows.get('BOOTSTRAP').maximum_samples=128,cursor:x=>x.rows.get('BOOTSTRAP').sequence=16,final:x=>x.rows.get('BOOTSTRAP').final=true,
 sampleMissing:x=>x.rows.delete('SAMPLE#000'),sampleHash:x=>x.rows.get('SAMPLE#000').digest=hash('bad'),receivedTime:x=>x.rows.get('SAMPLE#000').received_at=2000000,
 session:x=>{x.state.Cancelled=true;x.b.session=JSON.stringify(x.state);Object.assign(x.rows.get('BOOTSTRAP'),{canonical:JSON.stringify(x.b),digest:hash(x.b)});},
 scope:x=>{x.f.report.Progress.Fence=2;Object.assign(x.rows.get('SAMPLE#000'),{canonical:JSON.stringify(x.f.report),digest:hash(x.f.report)});}
}))test('reader rejects '+name,async()=>{const x=await inboxFixture();change(x);await assert.rejects(x.read());});
test('collector expectation derives assignment/final report from persisted bootstrap',async()=>{
 const x=await inboxFixture();await assert.rejects(async()=>adaptiveInboxExpectation((await x.read())!,hash('runtime'),hash('result')));
 x.f.report.Progress.Telemetry.Final=true;x.rows.get('BOOTSTRAP').final=true;Object.assign(x.rows.get('SAMPLE#000'),{canonical:JSON.stringify(x.f.report),digest:hash(x.f.report)});
 const r=(await x.read())!,e=adaptiveInboxExpectation(r,hash('runtime'),hash('result'));
 assert.equal(e.finalObservationHash,hash(x.f.report));assert.equal(e.taskId,x.b.taskId);assert.notEqual(e.assignmentHash,x.f.r.assignmentHash);
 const copy=structuredClone(r);copy.sample!.canonical+=' ';assert.throws(()=>adaptiveInboxExpectation(copy,hash('runtime'),hash('result')));
});

test('only the canonical locator attached to the final sample may supply a result version',async()=>{
 const x=await inboxFixture(),d=x.f.d,sha256=hash('result');
 const locator={key:'adaptive/'+d.campaign+'/'+d.epochId+'/results/'+d.token+'/'+sha256.slice(7)+'.json',version:'v1',sha256,bytes:16};
 const sample=x.rows.get('SAMPLE#000');
 Object.assign(sample,{result_canonical:JSON.stringify(locator),result_digest:hash(locator)});
 await assert.rejects(x.read(),/corrupt adaptive sample result locator/);
 x.f.report.Progress.Telemetry.Final=true;x.rows.get('BOOTSTRAP').final=true;
 Object.assign(sample,{canonical:JSON.stringify(x.f.report),digest:hash(x.f.report)});
 assert.deepEqual((await x.read())!.sample!.result,locator);
 sample.result_digest=hash('other');await assert.rejects(x.read(),/corrupt adaptive sample result locator/);
});
