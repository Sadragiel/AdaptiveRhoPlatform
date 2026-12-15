import test from 'node:test';import assert from 'node:assert/strict';
import {inspectScientificTerminalTaskReadV2 as inspect,allowDelayedTerminalTaskReadV2 as delayed} from '../lib/scientific-terminal-task-read-v2.js';
const arn='arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/'+'a'.repeat(32);
const missing=()=>({tasks:[],failures:[{arn,reason:'MISSING'}]});
const present=()=>({tasks:[{taskArn:arn,lastStatus:'STOPPED',containers:[{name:'worker',exitCode:0}]}],failures:[]});
test('available stopped tasks require exact identity and every container exit zero',()=>{
 assert.equal(inspect(present(),arn).terminalExitVerified,true);
 for(const change of [(r:any)=>r.tasks[0].taskArn+='x',(r:any)=>r.tasks[0].lastStatus='RUNNING',(r:any)=>r.tasks[0].containers=[],(r:any)=>r.tasks[0].containers.push({exitCode:1})]){const r=present();change(r);assert.throws(()=>inspect(r,arn,true));}
});
test('only an exact MISSING in delayed read mode is recorded as unavailable, never a successful exit',()=>{
 assert.throws(()=>inspect(missing(),arn));assert.deepEqual(inspect(missing(),arn,true),{taskArn:arn,terminalExitVerified:false,visibility:'MISSING'});
 for(const change of [(r:any)=>r.failures[0].reason='AccessDenied',(r:any)=>r.failures[0].arn+='x',(r:any)=>r.failures.push(r.failures[0]),(r:any)=>r.tasks.push(present().tasks[0])]){const r=missing();change(r);assert.throws(()=>inspect(r,arn,true));}
 assert.throws(()=>inspect({tasks:[],failures:[]},arn,true));
});
test('live execution remains strict; delayed evidence applies only to status at least one hour after stop',()=>{
 const stop=new Date('2026-09-16T00:49:00Z'),now=stop.getTime()+3600000;
 assert.equal(delayed('status',stop,now),true);assert.equal(delayed('status',stop,now-1),false);
 for(const mode of ['execute','preflight','reconcile'])assert.equal(delayed(mode,stop,now),false);
 assert.equal(delayed('status',undefined,now),false);assert.equal(delayed('status',new Date(NaN),now),false);
});
