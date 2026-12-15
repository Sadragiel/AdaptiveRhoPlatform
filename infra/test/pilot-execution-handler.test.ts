import test from 'node:test';import assert from 'node:assert/strict';
import {pilotExecutionHandler} from '../lib/pilot-execution-handler.js';
const h='sha256:'+'a'.repeat(64),runtime:any={python:'C:\\python.exe',pythonSource:'C:\\python',dotnet:'C:\\dotnet.exe',generatorDll:'C:\\worker.dll',generatorDllSha256:h,timeoutMilliseconds:120000};
test('pilot execution shard is explicit and cancellation precedes filesystem/process access',async()=>{
 const handler=pilotExecutionHandler(runtime,0);await assert.rejects(handler('missing',AbortSignal.abort(),'missing'));
 assert.throws(()=>pilotExecutionHandler(runtime,2 as any));
});
