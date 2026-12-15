import {test} from 'node:test';
import assert from 'node:assert/strict';
import {admitAdaptiveOwners} from '../lib/adaptive-owner-admission.js';
import {inboxFixture} from './fixtures/adaptive-inbox.js';
async function setup(){
 const x=await inboxFixture(),s=x.state,c=s.Campaign,p=c.Boundary.Plan;c.Starts=[];s.Tasks=[];
 Object.assign(c,{MaximumReservedMicroUsd:1000,PerStartReserveMicroUsd:100});Object.assign(p,{MaximumTotalStarts:8});p.Parameters.WorkerCount=2;
 let reserved=0,dispatches=0,n=0;
 const sessions={inspect:async()=>({canonical:JSON.stringify(s)})as any,apply:async(id:string,cmd:any)=>{
  reserved++;const ticket={Token:cmd.Token,Fence:1,Partition:cmd.Partition,EpochId:p.Parameters.EpochId,TaskStopped:false,Outcome:0,ReservedMicroUsd:100};
  c.Starts.push(ticket);s.Revision++;return {replayed:false,reservation:ticket,state:{}as any};}};
 const tasks={launch:async(id:string,token:string)=>{dispatches++;s.Tasks.push({Token:token});return {}as any;}};
 const run=()=>admitAdaptiveOwners(sessions,tasks,x.f.d.campaign,async()=>x.f.d.input,new AbortController().signal,()=>1000,
  ()=>`00000000-0000-0000-0000-${String(++n).padStart(12,'0')}`);
 return {...x,sessions,tasks,run,counts:()=>({reserved,dispatches})};
}
test('fills only the current target, stable partition IDs, at most two starts',async()=>{
 const x=await setup(),r=await x.run();assert.equal(r.launched.length,2);assert.deepEqual(r.launched.map(t=>t.partition),[0,1]);
 assert.equal((await x.run()).status,'at-target');assert.deepEqual(x.counts(),{reserved:2,dispatches:2});
});
for(const [status,change]of [
 ['closed',(x:any)=>x.state.Campaign.Boundary.Pending={}],['closed',(x:any)=>x.state.Cancelled=true],
 ['bounded',(x:any)=>x.state.Campaign.MaximumReservedMicroUsd=99],['bounded',(x:any)=>x.state.Campaign.Boundary.Plan.MaximumTotalStarts=0],
 ['unresolved',(x:any)=>x.state.Campaign.Starts.push({Token:'orphan',TaskStopped:false})],
]as const)test('admission refuses '+status,async()=>{const x=await setup();change(x);assert.equal((await x.run()).status,status);assert.deepEqual(x.counts(),{reserved:0,dispatches:0});});
test('lost reserve ACK, replay, or AccessDenied cannot grant a launch',async()=>{
 for(const kind of ['lost','replay','denied']){const x=await setup();x.sessions.apply=async()=>{
  if(kind==='replay')return {replayed:true,reservation:null as any,state:{}as any};throw Object.assign(Error(kind),{name:kind==='denied'?'AccessDenied':'Error'});};
  await assert.rejects(x.run());assert.equal(x.counts().dispatches,0);
 }
});
test('lost launch ACK leaves its reservation and prevents a second admission pass',async()=>{
 const x=await setup();let sends=0;x.tasks.launch=async()=>{sends++;throw Error('lost launch');};
 await assert.rejects(x.run());assert.equal((await x.run()).status,'unresolved');assert.equal(sends,1);assert.equal(x.counts().reserved,1);
});
