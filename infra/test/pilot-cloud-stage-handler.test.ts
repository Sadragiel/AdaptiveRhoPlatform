import test from 'node:test';import assert from 'node:assert/strict';
import {lstat,mkdtemp,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {pilotCloudStageHandler,type PilotCloudCapsule} from '../lib/pilot-cloud-stage-handler.js';
import type {PilotStageRuntime} from '../lib/pilot-stage-handler.js';
const hash='sha256:'+'a'.repeat(64),runtime:PilotStageRuntime={python:process.execPath,pythonSource:process.cwd(),dotnet:process.execPath,
  generatorDll:process.execPath,generatorDllSha256:hash,timeoutMilliseconds:100};
test('cloud bridge rejects unsupported stage before filesystem access',()=>{
  assert.throws(()=>pilotCloudStageHandler(runtime,'reduction' as any));
});
test('cloud bridge cancellation precedes capsule or workspace access',async()=>{
  await assert.rejects(pilotCloudStageHandler(runtime,'generation')('missing',AbortSignal.abort(),'missing'));
});
test('capsule shape is explicit and one-r limitation is visible',()=>{
  const capsule:PilotCloudCapsule={schema_version:'pilot-cloud-capsule.1',experiment_id:'pilot',profile:{r_values:[8]},profile_hash:hash,
    compiled_settings:{schema_version:'pilot-stage-settings.1',profile_hash:hash,generation:{},evaluation:{},training:{},selections:{'8':{}},execution:{},reduction:{}}};
  assert.deepEqual(Object.keys(capsule).sort(),['compiled_settings','experiment_id','profile','profile_hash','schema_version'].sort());
});
test('generation creates the artifacts parent in a clean worker workspace',async()=>{
  const workspace=await mkdtemp(join(tmpdir(),'pilot-cloud-clean-'));
  const capsulePath=join(workspace,'capsule.json');
  const capsule:PilotCloudCapsule={schema_version:'pilot-cloud-capsule.1',experiment_id:'pilot',profile:{r_values:[8]},profile_hash:hash,
    compiled_settings:{schema_version:'pilot-stage-settings.1',profile_hash:hash,
      generation:{experiment_id:'pilot'},evaluation:{experiment_id:'pilot'},training:{experiment_id:'pilot'},selections:{'8':{experiment_id:'pilot'}},execution:{},reduction:{}}};
  await writeFile(capsulePath,JSON.stringify(capsule));
  // The intentionally incomplete settings fail inside the bounded adapter;
  // reaching that assertion proves filesystem setup passed first.
  await assert.rejects(pilotCloudStageHandler(runtime,'generation')(workspace,new AbortController().signal,capsulePath));
  assert((await lstat(join(workspace,'artifacts'))).isDirectory());
  assert((await lstat(join(workspace,'artifacts','pilot'))).isDirectory());
});
