import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pilotStageHandler,type PilotStageRuntime,type PilotStageBinding} from '../lib/pilot-stage-handler.js';
const hash='sha256:'+'a'.repeat(64);
const runtime:PilotStageRuntime={python:process.execPath,pythonSource:process.cwd(),dotnet:process.execPath,generatorDll:process.execPath,generatorDllSha256:hash,timeoutMilliseconds:100};
const binding:PilotStageBinding={stage:'training',experimentId:'calibration',profileBytesSha256:hash,profileHash:hash,settingsSha256:hash};
test('pilot handler rejects relative runtime, stage and time/hash bounds',()=>{
  assert.throws(()=>pilotStageHandler({...runtime,python:'python'},binding));
  assert.throws(()=>pilotStageHandler({...runtime,timeoutMilliseconds:600001},binding));
  assert.throws(()=>pilotStageHandler(runtime,{...binding,stage:'execution' as any}));
  assert.throws(()=>pilotStageHandler(runtime,{...binding,profileHash:'latest'}));
});
test('pilot cancellation precedes filesystem/process access',async()=>{
  await assert.rejects(pilotStageHandler(runtime,binding)('missing',AbortSignal.abort()));
});
test('pilot bytes must match the frozen host binding before any subprocess',async()=>{
  const root=await mkdtemp(join(tmpdir(),'adaptive-pilot-handler-'));
  await mkdir(join(root,'artifacts','pilot'),{recursive:true});
  await writeFile(join(root,'artifacts','pilot','profile.json'),'{}',{flag:'wx'});
  await assert.rejects(pilotStageHandler(runtime,binding)(root,new AbortController().signal),/sha256/);
});
