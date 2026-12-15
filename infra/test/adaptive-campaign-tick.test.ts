import {test} from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveCampaignTick} from '../lib/adaptive-campaign-tick.js';
import {inboxFixture} from './fixtures/adaptive-inbox.js';
async function setup(){
 const f=await inboxFixture(),s=f.state,c=s.Campaign,p=c.Boundary.Plan,events:string[]=[];
 p.Parameters.WorkerCount=1;p.MaximumTotalStarts=8;c.MaximumReservedMicroUsd=1000;c.PerStartReserveMicroUsd=100;
 for(const t of c.Starts)Object.assign(t,{EpochId:'initial',ReservedMicroUsd:100});
 const sessions={inspect:async()=>({canonical:JSON.stringify(s)})as any,inspectEffect:async()=>({})as any,
  fundingStatus:async()=>({funded:true,cancelled:false,launchEnabled:true,deadline:2000})as any,
  apply:async(_c:string,cmd:any)=>{events.push(cmd.Operation);s.Revision++;
   if(cmd.Operation==='close')c.Closures.push({EpochId:p.Parameters.EpochId,Completed:cmd.Succeeded,Reason:cmd.Reason});
   else if(cmd.Operation==='activate'){c.Boundary.Plan=c.Boundary.Pending.Target;c.Boundary.Pending=null;}
   else if(cmd.Operation==='reserve'){const t={Token:cmd.Token,Partition:cmd.Partition,Fence:1,TaskStopped:false,Outcome:0,ReservedMicroUsd:100,EpochId:c.Boundary.Plan.Parameters.EpochId};c.Starts.push(t);return {replayed:false,reservation:t,state:{}as any};}
   return {replayed:false,reservation:null,state:{}as any};}};
 const tasks={reconcile:async()=>{events.push('reconcile');return 'ACTIVE' as const;},discover:async()=>{events.push('discover');return 'ACTIVE' as const;},
  launch:async(_c:string,token:string)=>{events.push('launch');s.Tasks.push({Token:token,TaskId:'task'});return 'ACTIVE' as const;}};
 const ports={sessions,tasks,inbox:f.reader,inputForPlan:async()=>f.f.d.input,estimatedCostMicroUsd:async()=>0,
  collect:async(_c:string,token:string)=>{events.push('collect');c.Starts.find((t:any)=>t.Token===token).Outcome=1;}};
 let n=0;const run=()=>adaptiveCampaignTick(ports,f.f.d.campaign,new AbortController().signal,()=>1000000,()=>`00000000-0000-0000-0000-${String(++n).padStart(12,'0')}`);
 return {s,c,p,events,ports,run};
}
test('unknown dispatch is not retried or converted into a new start',async()=>{
 const x=await setup();x.s.Tasks=[];x.ports.sessions.inspectEffect=async()=>null;
 assert.equal((await x.run()).status,'unresolved-reservation');assert.deepEqual(x.events,[]);
});
test('cancellation still reconciles active owners, then closes admission',async()=>{
 const x=await setup();x.s.Cancelled=true;assert.equal((await x.run()).status,'halted');assert.deepEqual(x.events,['reconcile']);
});
test('pending transition waits for actual STOPPED evidence',async()=>{
 const x=await setup();x.c.Boundary.Pending={Target:structuredClone(x.p)};
 assert.equal((await x.run()).status,'draining');assert.deepEqual(x.events,['reconcile']);
});
test('resolved pending epoch closes, activates and fills new target in order',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});const target=structuredClone(x.p);
 target.Parameters.EpochId='next';target.Parameters.WorkerCount=2;x.c.Boundary.Pending={Target:target};
 assert.equal((await x.run()).status,'progress');assert.deepEqual(x.events,['close','activate','reserve','launch','reserve','launch']);
 assert.equal(x.c.Closures[0].Completed,false);
});
test('activation resumes from a previously committed close without repeating it',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});const target=structuredClone(x.p);target.Parameters.EpochId='next';
 x.c.Boundary.Pending={Target:target};x.c.Closures.push({EpochId:'initial',Completed:false});await x.run();assert.equal(x.events[0],'activate');assert.ok(!x.events.includes('close'));
});
test('stop alone is not success; collection must resolve each logical partition',async()=>{
 const x=await setup();x.c.Starts[0].TaskStopped=true;x.c.Starts.push({...x.c.Starts[0],Token:'second',Partition:1});
 assert.equal((await x.run()).status,'completed');assert.deepEqual(x.events,['collect','collect','close']);assert.equal(x.c.Closures[0].Completed,true);
});
test('failed mathematical acceptance propagates without closing or launching',async()=>{
 const x=await setup();x.c.Starts[0].TaskStopped=true;x.ports.collect=async()=>{throw Error('invalid equation');};
 await assert.rejects(x.run(),/invalid equation/);assert.deepEqual(x.events,[]);
});
test('unfundable next epoch is retained, no close/activate/start mutation',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});x.c.Boundary.Pending={Target:structuredClone(x.p)};x.p.MaximumTotalStarts=2;
 assert.equal((await x.run()).status,'bounded');assert.deepEqual(x.events,[]);
});
test('AccessDenied from task observation propagates immediately',async()=>{
 const x=await setup();x.ports.tasks.reconcile=async()=>{throw Object.assign(Error('denied'),{name:'AccessDenied'});};
 await assert.rejects(x.run(),{name:'AccessDenied'});assert.deepEqual(x.events,[]);
});
test('history must cover the entire next epoch, not only its activation',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});x.c.Boundary.Pending={Target:structuredClone(x.p)};
 x.s.Revision=246;assert.equal((await x.run()).status,'bounded');assert.deepEqual(x.events,[]);
});
test('exhausted start capacity surfaces a bounded outcome instead of continued progress',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});x.p.MaximumTotalStarts=1;
 assert.equal((await x.run()).status,'bounded');assert.deepEqual(x.events,[]);
});
test('lost close reply stops the pass and cannot launch before fresh state inspection',async()=>{
 const x=await setup();Object.assign(x.c.Starts[0],{TaskStopped:true,Outcome:2});x.c.Boundary.Pending={Target:structuredClone(x.p)};
 const original=x.ports.sessions.apply;x.ports.sessions.apply=async(id,cmd)=>{await original(id,cmd);throw Error('lost close ACK');};
 await assert.rejects(x.run(),/lost close ACK/);assert.deepEqual(x.events,['close']);
});
