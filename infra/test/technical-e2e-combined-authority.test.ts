import test from 'node:test';import assert from 'node:assert/strict';
import {singleInvocationAuthorityMaterializer,technicalE2eCompletedFreshnessEvidence,technicalE2eExpectedStackHashes} from '../scripts/support/technical-e2e-combined-authority.js';

const h=(x:string)=>'sha256:'+x.repeat(64),initial={'AdaptiveRhoPlatform-dev-ExecutionPlane':h('1'),'AdaptiveRhoPlatform-dev-ControlPlane':h('2')},
 completion={groupHash:h('3'),receiptsHash:h('4'),stackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':h('5'),'AdaptiveRhoPlatform-dev-ControlPlane':h('6')},readbackHash:h('7'),readinessHash:h('8')};
test('authority baseline is stage-specific and completed state is exact',()=>{
 assert.deepEqual(technicalE2eExpectedStackHashes('initial',initial,undefined),initial);
 assert.deepEqual(technicalE2eExpectedStackHashes('completed',initial,completion),completion.stackHashes);
 assert.throws(()=>technicalE2eExpectedStackHashes('completed',initial,{...completion,stackHashes:{...completion.stackHashes,Extra:h('9')}}));
});
test('completed freshness evidence binds every immutable predecessor',()=>{
 const evidence=technicalE2eCompletedFreshnessEvidence(h('a'),completion,{phase:'launch-binding'},{kind:'launch-capsule'});
 assert.equal(evidence.priorPacketHash,h('a'));for(const value of Object.values(evidence))assert.match(value,/^sha256:[a-f0-9]{64}$/);
 assert.notEqual(evidence.groupCompletionHash,evidence.launchCompletionHash);
});
test('one invocation reuses the exact authority snapshot per stage',async()=>{
 let calls=0;const materialize=singleInvocationAuthorityMaterializer(async(stage:'initial'|'completed')=>({stage,call:++calls}));
 const [first,second]=await Promise.all([materialize('initial'),materialize('initial')]);
 assert.strictEqual(first,second);assert.deepEqual(first,{stage:'initial',call:1});assert.equal(calls,1);
 assert.deepEqual(await materialize('completed'),{stage:'completed',call:2});assert.equal(calls,2);
});
test('one invocation caches a failed authority materialization without retry',async()=>{
 let calls=0;const failure=Error('readiness capture failed'),materialize=singleInvocationAuthorityMaterializer(async(_stage:'initial')=>{calls++;throw failure;});
 await assert.rejects(materialize('initial'),error=>error===failure);
 await assert.rejects(materialize('initial'),error=>error===failure);
 assert.equal(calls,1);
});
