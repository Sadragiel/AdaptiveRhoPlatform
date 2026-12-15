import test from 'node:test';import assert from 'node:assert/strict';import {assertImageRuntimeConfigEquivalent} from '../lib/image-config-equivalence.js';
const p={User:'65532:65532',Env:['PYTHONPATH=/app/python'],Entrypoint:['python','-m','awslambdaric'],Cmd:['handler'],WorkingDir:'/app',ArgsEscaped:true};
test('only explicit empty legacy Docker inspect fields normalize; runtime config remains exact',()=>{
 assert.equal(assertImageRuntimeConfigEquivalent({...p,AttachStderr:false,Labels:null},p).runtimeEquivalent,true);
 assert.deepEqual(assertImageRuntimeConfigEquivalent(p,p).ignoredEmptyLegacyFields,[]);
 for(const edit of [{User:'root'},{Env:[]},{Entrypoint:['sh']},{Cmd:[]},{WorkingDir:'/tmp'},{ArgsEscaped:false},{Labels:{owner:'unknown'}},{AttachStderr:true},{Healthcheck:{Test:['NONE']}},{Volumes:{'/tmp':{}}}])
  assert.throws(()=>assertImageRuntimeConfigEquivalent(p,{...p,...edit}));
});
