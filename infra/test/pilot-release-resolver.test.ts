import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {resolvePilotRelease} from '../lib/pilot-release-resolver.js';import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
const root=resolve(__dirname,'../..'),manifest=JSON.parse(readFileSync(resolve(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v1/manifest.json'),'utf8'));
const scopeInput=JSON.parse(readFileSync(resolve(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v1/validator-scope-input.json'),'utf8'));
const account='000000000000',oldPlan=launchFixtureV2().plan,images={python:'sha256:'+'b'.repeat(64),execution:'sha256:'+'c'.repeat(64)};
const tasks:any=Object.fromEntries(['generation','evaluation','training','selection','execution','reduction'].map((s,i)=>[s,`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-scientific-${s}:${i+10}`]));
const receipts=manifest.settings.map((s:any,i:number)=>({key:s.key,version_id:'version-'+i,sha256:s.sha256,bytes:s.bytes}));
const input=()=>({manifest,scopeInput,oldPlan,receipts,tasks,images,codeRevision:'a'.repeat(40)});
test('pilot resolver binds exact published settings, observed task revisions and image digests',()=>{const r=resolvePilotRelease(input());
 assert.equal(r.plan.stages.execution.settings.length,2);assert.equal(r.plan.stages.generation.settings.length,1);
 assert.equal(r.plan.stages.execution.imageDigest,images.execution);assert.equal(r.plan.stages.reduction.imageDigest,images.python);
 assert.equal(r.scope.images.execution,images.execution);assert.equal(r.scope.images.training,images.python);
 assert.match(r.scopeHash,/^sha256:/);assert.equal(r.deployAuthorized,false);assert.equal(r.launchAuthorized,false);});
test('pilot resolver rejects publication, task and pre-resolved-scope drift',()=>{
 const missing=input();missing.receipts=missing.receipts.slice(1);assert.throws(()=>resolvePilotRelease(missing));
 const task=input();task.tasks.execution=task.tasks.generation;assert.throws(()=>resolvePilotRelease(task));
 const scope=input();scope.scopeInput=structuredClone(scope.scopeInput);scope.scopeInput.stage_images.execution=images.execution;assert.throws(()=>resolvePilotRelease(scope));
});
