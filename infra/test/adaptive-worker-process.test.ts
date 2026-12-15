import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {runAdaptiveWorkerProcess} from '../lib/adaptive-worker-process.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

const signal=new AbortController().signal;
const spec=(code:string,timeout=5000)=>({executable:process.execPath,args:['-e',code],cwd:resolve('.'),timeoutMilliseconds:timeout,signal});
const child=`const p=JSON.stringify({fixture:true});process.stdout.write('ADAPTIVE_PROGRESS '+p+'\\n');
 process.stdin.once('data',b=>{if(b.toString()!=='ACK '+require('node:crypto').createHash('sha256').update(p).digest('hex').replace(/^/,'sha256:')+'\\n')process.exit(9);
 process.stdout.write('{}\\n');process.exit(0);});`;
test('adaptive process waits for sink completion before acknowledging exact bytes',async()=>{
  let accepted=false;
  assert.equal(await runAdaptiveWorkerProcess(spec(child),async text=>{assert.equal(contentHash(Buffer.from(text)),contentHash(Buffer.from('{"fixture":true}')));
    await new Promise(r=>setTimeout(r,20));accepted=true;}),'{}');
  assert.equal(accepted,true);
});
test('adaptive process kills on sink failure, without accepting a result',async()=>{
  await assert.rejects(runAdaptiveWorkerProcess(spec(child),async()=>{throw Error('injected durability failure');}),/sink or protocol/);
});
test('uncooperative sink cannot hang timeout or cancellation',async()=>{
  const start=Date.now();await assert.rejects(runAdaptiveWorkerProcess(spec(child,150),()=>new Promise(()=>{})),/timeout/);
  assert.ok(Date.now()-start<4000);
  const c=new AbortController();const running=runAdaptiveWorkerProcess({...spec(child),signal:c.signal},()=>new Promise(()=>{}));
  setTimeout(()=>c.abort(),100);await assert.rejects(running,/cancelled/);
});
for(const code of ["process.stdout.write('{}\\n')","process.stdout.write('garbage\\n')",
  "process.stdout.write('x'.repeat(20000))","process.stderr.write('x'.repeat(70000));setInterval(()=>{},1000)",
  "process.stdout.write('ADAPTIVE_PROGRESS {}\\n');process.exit(1)"]){
  test('rejects incomplete, oversized or failed child: '+code.slice(0,55),async()=>{
    await assert.rejects(runAdaptiveWorkerProcess(spec(code),async()=>{}));
  });
}
test('local adaptive process does not inherit operator AWS secrets',async()=>{
  await runAdaptiveWorkerProcess(spec("if(Object.keys(process.env).some(k=>k.startsWith('AWS_')))process.exit(3);"+child),async()=>{});
});
