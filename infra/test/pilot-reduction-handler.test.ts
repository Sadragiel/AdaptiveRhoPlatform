import test from 'node:test';import assert from 'node:assert/strict';
import {pilotReductionHandler} from '../lib/pilot-reduction-handler.js';
const runtime:any={python:'C:\\python.exe',pythonSource:'C:\\python',dotnet:'C:\\dotnet.exe',generatorDll:'C:\\worker.dll',generatorDllSha256:'sha256:'+'a'.repeat(64),timeoutMilliseconds:120000};
test('pilot reduction checks cancellation before filesystem/process access',async()=>{
 const handler=pilotReductionHandler(runtime);await assert.rejects(handler('missing',AbortSignal.abort(),'missing'));
});
