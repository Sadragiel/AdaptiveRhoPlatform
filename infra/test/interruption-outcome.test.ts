import test from 'node:test';
import assert from 'node:assert/strict';
import { interruptionOutcome, MonitorView } from '../scripts/support/interruption-outcome.js';
test('recovery requires stopped failed injected task, replacement and both successful partitions',()=>{
  const v:MonitorView={status:'SUCCEEDED',starts:3,active:0,unattached:0,injectedTask:'a',tasks:[
    {arn:'a',partition:0,status:'STOPPED',exitCode:137},{arn:'b',partition:1,status:'STOPPED',exitCode:0},
    {arn:'c',partition:0,status:'STOPPED',exitCode:0}]};
  assert.equal(interruptionOutcome(v),'recovered-candidate');
  assert.equal(interruptionOutcome({...v,injectedTask:undefined}),'inconclusive');
  assert.equal(interruptionOutcome({...v,active:1}),'pending');
  assert.equal(interruptionOutcome({...v,unattached:1}),'pending');
  assert.equal(interruptionOutcome({...v,status:'FAILED'}),'failed');
  assert.equal(interruptionOutcome({...v,tasks:v.tasks.slice(1)}),'pending');
  assert.equal(interruptionOutcome({...v,tasks:v.tasks.map(t=>({...t,exitCode:0}))}),'inconclusive');
  assert.throws(()=>interruptionOutcome({...v,starts:4}));
});
