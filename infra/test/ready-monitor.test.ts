import assert from 'node:assert/strict';
import test from 'node:test';
import { monitorReady, ReadyMonitorSnapshot } from '../scripts/support/ready-monitor.js';
function fixture(){
 const s:ReadyMonitorSnapshot={status:'RUNNING',starts:2,active:2,unattached:0,tasks:[],deadline:1900,intentExists:false};
 let injects=0,cleanups=0,sleeps=0,finishes=0;
 const p={async snapshot(){return s;},async inject(){injects++;if(injects===3)s.intentExists=true;return injects===3?'stop-requested':'inconclusive';},
 async cleanup(){cleanups++;},async finish(){finishes++;},async sleep(){if(++sleeps===5){s.status='FAILED';s.active=0;s.starts=0;}}};
 return{s,p,counts:()=>({injects,cleanups,sleeps,finishes})};
}
test('not-ready observations continue polling; durable intent prevents reinjection',async()=>{
 const f=fixture();await monitorReady(f.p,()=>1000);assert.equal(f.counts().injects,3);assert.equal(f.counts().finishes,1);
});
test('resume never injects and cleanup is bounded to one pass',async()=>{
 const f=fixture();await monitorReady(f.p,()=>1900,true);assert.equal(f.counts().injects,0);assert.equal(f.counts().cleanups,1);
});
test('uncertain mutation or AccessDenied stops monitor without further calls',async()=>{
 const f=fixture();f.p.inject=async()=>{throw Object.assign(new Error('denied'),{name:'AccessDeniedException'});};
 await assert.rejects(monitorReady(f.p,()=>1000),{name:'AccessDeniedException'});assert.equal(f.counts().sleeps,0);assert.equal(f.counts().cleanups,0);
});
