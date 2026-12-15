import assert from 'node:assert/strict';
import test from 'node:test';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {inspectAdaptiveScientificSource,parseAdaptiveScientificLineage,adaptiveScientificSourceId} from '../lib/adaptive-scientific-lineage.js';
import {lineageFixture,signal,clock} from './fixtures/adaptive-scientific.js';
import {pilotLineageFixture} from './fixtures/adaptive-scientific-pilot.js';
const h=(s:string)=>'sha256:'+s.repeat(64);
test('accepted four-stage ancestry binds TEST source, selected walk and model separately from parent',async()=>{
 const x=await lineageFixture(),proof=await inspectAdaptiveScientificSource(x.body,x.options,x.ports,signal,clock);
 assert.equal(proof.lineage.dependencies.length,4);assert.notEqual(proof.lineage.walkConfigurationHash,proof.lineage.campaignConfigurationHash);
 assert.equal(proof.lineage.modelHash,contentHash(x.data.model));assert.equal(proof.lineage.sourceExperimentId.length,32);
 assert.deepEqual(parseAdaptiveScientificLineage(Buffer.from(JSON.stringify(proof.lineage)),proof.lineageHash,proof.source),proof.lineage);
 assert.equal(JSON.parse(Buffer.from(JSON.parse(proof.source.toString()).context.base64,'base64').toString()).split,'test');
});
test('bounded source ID preserves distinct parent/policy/walk identities deterministically',()=>{
 const base=adaptiveScientificSourceId('v2-long-name',h('a'),'random',h('b'));
 assert.equal(base.length,32);assert.equal(base,adaptiveScientificSourceId('v2-long-name',h('a'),'random',h('b')));
 for(const args of [['v2-other',h('a'),'random',h('b')],['v2-long-name',h('c'),'random',h('b')],['v2-long-name',h('a'),'neural_only',h('b')],['v2-long-name',h('a'),'random',h('d')]])
  assert.notEqual(base,adaptiveScientificSourceId(...args as [string,string,string,string]));
});
for(const [label,change]of Object.entries<(x:any)=>void>({train:x=>x.context.split='train',validation:x=>x.context.split='validation',
 model:x=>x.selectionOverrides.model_sha256=h('9'),held:x=>x.heldOverrides.context_index=8,candidate:x=>x.policy.candidate.configuration_hash=h('9')}))
 test('source refuses '+label+' substitution even with rehashed artifacts',async()=>{const x=await lineageFixture(change);await assert.rejects(inspectAdaptiveScientificSource(x.body,x.options,x.ports,signal,clock));});
test('source refuses missing/unaccepted versions, corrupt bytes, unknown policy and parent race',async()=>{
 const a=await lineageFixture();a.ports.completed=async()=>({...a.refs[0],version_id:'other'});await assert.rejects(inspectAdaptiveScientificSource(a.body,a.options,a.ports,signal,clock));
 const b=await lineageFixture();b.objects.set([...b.objects.keys()][0],Buffer.from('corrupt'));await assert.rejects(inspectAdaptiveScientificSource(b.body,b.options,b.ports,signal,clock));
 const c=await lineageFixture();await assert.rejects(inspectAdaptiveScientificSource(c.body,{...c.options,policy:'unknown'} as any,c.ports,signal,clock));
 const d=await lineageFixture(),inspect=d.ports.campaign.inspect;let calls=0;d.ports.campaign.inspect=async()=>{const s=await inspect();if(++calls===3)s.revision++;return s;};
 await assert.rejects(inspectAdaptiveScientificSource(d.body,d.options,d.ports,signal,clock),/parent changed/);
});
test('source closed binding rejects injected fields and cancellation without reading objects',async()=>{
 const x=await lineageFixture(),proof=await inspectAdaptiveScientificSource(x.body,x.options,x.ports,signal,clock),bytes=Buffer.from(JSON.stringify({...proof.lineage,allowLaunch:true}));
 assert.throws(()=>parseAdaptiveScientificLineage(bytes,contentHash(bytes),proof.source));
 const abort=new AbortController();abort.abort();let reads=0;x.ports.read=async()=>{reads++;return Buffer.alloc(0);};
 await assert.rejects(inspectAdaptiveScientificSource(x.body,x.options,x.ports,abort.signal,clock));assert.equal(reads,0);
});
test('exact 40/8 pilot receipts deterministically bind the first ordered TEST selection without legacy held file',async()=>{
 const x=await pilotLineageFixture(),proof=await inspectAdaptiveScientificSource(x.body,x.options,x.ports,signal,clock),source=JSON.parse(proof.source.toString()),
  selected=JSON.parse(Buffer.from(source.context.base64,'base64').toString());
 assert.equal(selected.context_id,JSON.parse(x.contexts[16].toString()).context_id);assert.equal(selected.split,'test');
 assert.equal(proof.lineage.dependencies.length,4);assert.equal(proof.lineage.contextHash,contentHash(x.contexts[16]));
 assert.deepEqual(parseAdaptiveScientificLineage(Buffer.from(JSON.stringify(proof.lineage)),proof.lineageHash,proof.source),proof.lineage);
});
for(const [label,mutate,pattern]of [
 ['mixed receipts',(x:any)=>x.omitReceiptStage='evaluation',/mixed adaptive scientific source modes/],
 ['missing pilot receipts',(x:any)=>x.omitReceiptStage='all',/required (stage artifact|adaptive source file) absent/],
 ['unordered selections',(x:any)=>x.indices=[17,16,18,19,36,37,38,39],/selection order/],
 ['duplicate selection',(x:any)=>x.indices=[16,16,18,19,36,37,38,39],/selection order/],
 ['non-TEST selection',(x:any)=>x.nonTestIndex=16,/TEST context/],
 ['mixed profile receipts',(x:any)=>x.profileMismatchStage='selection',/mixed pilot profile receipts/],
 ['policy configuration drift',(x:any)=>x.policyConfigurationMismatch=true,/selected policy/],
 ['selection context drift',(x:any)=>x.selectionContextMismatch=true,/TEST context/]
] as const)test('pilot source refuses '+label,async()=>{const x=await pilotLineageFixture(mutate);await assert.rejects(inspectAdaptiveScientificSource(x.body,x.options,x.ports,signal,clock),pattern);});
