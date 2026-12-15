import test from 'node:test';
import assert from 'node:assert/strict';
import {AdaptiveRuntimeRegistry,adaptiveInlineRuntimeRegistryRow,parseAdaptiveRuntimePackage,tokenFreeAdaptiveWork,type AdaptiveRuntimePackage} from '../lib/adaptive-runtime-registry.js';
import {admissionFixture,encode,hash,signal} from './fixtures/adaptive-admission.js';
import {startFixture} from './fixtures/adaptive-start.js';
const fixture=admissionFixture();
async function packet(){const f=await fixture;const p:AdaptiveRuntimePackage={schemaVersion:'14B.adaptive-runtime-package.1',prepared:structuredClone(f.prepared),bindingRaw:f.input.bindingRaw,
 work:tokenFreeAdaptiveWork(f.input.body),options:f.input.options,completionFunctionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1'};return{f,p};}
test('one package preserves all ten prepared pins and contains no callback token',async()=>{const{f,p}=await packet(),r=parseAdaptiveRuntimePackage(encode(p));assert.equal(r.controller.grantHash,f.binding.grantHash);
 assert.equal(r.binding.inputDigest,f.binding.inputDigest);assert.equal(Object.keys(r.package.prepared.artifacts).length,10);
 const full={...JSON.parse(f.input.body),task_token:'synthetic-bearer'};delete(full as any).callback_token_hash;assert.ok(!tokenFreeAdaptiveWork(encode(full)).includes('synthetic-bearer'));});
const changes:Record<string,(p:any)=>void>={secret:p=>{p.work=encode({...JSON.parse(p.work),task_token:'secret'});},unknown:p=>{p.account='000000000000';},
 file:p=>{p.prepared.artifacts['source.json']='{}';},missing:p=>{delete p.prepared.artifacts['watchdog-scope.json'];},inventory:p=>{const m=JSON.parse(p.prepared.manifest);m.inventory['source.json'].sha256=hash({});p.prepared.manifest=encode(m);},
 parent:p=>{const b=JSON.parse(p.bindingRaw);b.parentCampaign='v2-other';p.bindingRaw=encode(b);},options:p=>{p.options={...p.options,policy:'random'};},
 version:p=>{p.completionFunctionArn=p.completionFunctionArn.slice(0,-2);},foreign:p=>{p.completionFunctionArn=p.completionFunctionArn.replace('000000000000','111111111111');},
 whitespace:p=>{p.work=' '+p.work;},mutable:p=>{p.prepared.artifacts['controller-scope.json']='{}';}};
for(const[name,change]of Object.entries(changes))test('package rejects '+name,async()=>{const{p}=await packet();change(p);assert.throws(()=>parseAdaptiveRuntimePackage(encode(p)));});

test('inline registry validates exact package and anchor hashes without reading S3',async()=>{
 const t=await startFixture(),{pk,ak,binding}=t.f;
 const receipt=t.get(ak,'ADMISSION')!,row=adaptiveInlineRuntimeRegistryRow(t.raw,receipt.digest);
 const key=encode([pk,row.sk]),forbidden=async()=>{throw Error('unexpected S3 call');};
 const registry=new AdaptiveRuntimeRegistry(t.client,'synthetic',{read:forbidden,putIfAbsent:forbidden});
 t.rows.set(key,row);
 assert.deepEqual((await registry.load(binding.parentCampaign,signal)).package,JSON.parse(t.raw));
 for(const change of [
  (value:any)=>{value.bytes++;},(value:any)=>{value.bindingHash=hash('other');},
  (value:any)=>{value.adaptiveCampaign='foreign';},(value:any)=>{value.packageRaw+=' ';},
 ]){
  const value=JSON.parse(row.canonical);change(value);
  t.rows.set(key,{...row,canonical:encode(value),digest:hash(value)});
  await assert.rejects(registry.load(binding.parentCampaign,signal));
 }
 assert.throws(()=>adaptiveInlineRuntimeRegistryRow('x'.repeat(64001),receipt.digest),/outside bound/);
});
