import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeAdaptiveInbox} from '../lib/adaptive-inbox-observer.js';
import {inboxFixture} from './fixtures/adaptive-inbox.js';
import {hash} from './fixtures/adaptive-result.js';
const signal=()=>new AbortController().signal;
async function setup(){
 const x=await inboxFixture();let now=1000000,applies=0,lose=false,deny=false;const f={funded:true,cancelled:false,launchEnabled:true,runtimeHash:hash(x.f.d.runtime),deadline:2000};
 const inspect=async()=>({canonical:JSON.stringify(x.state),digest:hash(x.state),initialDigest:hash('initial'),summary:{}}as any);
 const sessions={inspect,fundingStatus:async()=>f,inspectEffect:async()=>({canonical:JSON.stringify(x.f.d),digest:hash(x.f.d),createdAt:999}),
  apply:async(campaign:string,command:any)=>{applies++;if(deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
   assert.equal(command.ExpectedRevision,x.state.Revision);x.state.Revision++;x.state.Requests.push({RequestId:command.RequestId,RequestHash:hash(command)});
   x.state.Telemetry.LastSeen=structuredClone(command.Observation.Reports);x.state.Telemetry.LastRoundUnixMilliseconds=command.Observation.ObservedAtUnixMilliseconds;
   if(lose)throw Error('lost commit reply');return {replayed:false,reservation:null,state:await inspect()};}};
 return {...x,sessions,funding:f,applies:()=>applies,clock:(v:number)=>{now=v;},lose:()=>{lose=true;},deny:()=>{deny=true;},
  run:(cost=0)=>observeAdaptiveInbox(sessions,x.reader,x.f.d.campaign,cost,signal(),()=>now)};
}
test('one controller command binds all source hashes and one trusted timestamp',async()=>{
 const x=await setup(),r=await x.run();assert.equal(r.status,'applied');assert.equal(r.samples[0].sha256,hash(x.f.report));
 assert.equal(r.command!.NowUnixSeconds,1000);assert.equal((r.command!.Observation as any).ObservedAtUnixMilliseconds,1000000);
 assert.equal(x.applies(),1);x.clock(1001000);assert.equal((await x.run()).status,'waiting');assert.equal(x.applies(),1);
});
test('lost ACK is read-reconciled without a second mutation',async()=>{
 const x=await setup();x.lose();assert.equal((await x.run()).status,'reconciled');assert.equal(x.applies(),1);
 x.clock(1001000);assert.equal((await x.run()).status,'waiting');assert.equal(x.applies(),1);
});
test('AccessDenied never reads back to disguise failure',async()=>{
 const x=await setup();x.deny();let inspections=0;const original=x.sessions.inspect;x.sessions.inspect=async()=>{inspections++;return original();};
 await assert.rejects(x.run(),{name:'AccessDeniedException'});assert.equal(inspections,1);assert.equal(x.applies(),1);
});
test('uncommitted/conflicting CAS is not retried',async()=>{
 const x=await setup();let calls=0;x.sessions.apply=async()=>{calls++;throw Error('CAS conflict');};await assert.rejects(x.run(),/CAS conflict/);assert.equal(calls,1);
});
test('duplicate still-fresh samples wait; genuinely stale samples become health-only observation',async()=>{
 const x=await setup();await x.run();x.clock(1002000);assert.equal((await x.run()).status,'waiting');
 x.clock(1005000);assert.equal((await x.run()).status,'applied');assert.equal(x.applies(),2);
});
test('partial cohort waits instead of inventing total throughput',async()=>{
 const x=await setup();x.state.Campaign.Starts.push({...x.state.Campaign.Starts[0],Token:'unattached'});assert.equal((await x.run()).status,'waiting');assert.equal(x.applies(),0);
 // Rising trusted cost at safety threshold must not wait for new counters.
 assert.equal((await x.run(8500)).status,'applied');assert.equal(x.applies(),1);
});
for(const [status,change]of [
 ['halted',(x:any)=>x.funding.cancelled=true],['halted',(x:any)=>x.state.Cancelled=true],['draining',(x:any)=>x.state.Campaign.Boundary.Pending={}],
 ['idle',(x:any)=>x.state.Campaign.Starts=[]],['history-limited',(x:any)=>x.state.Revision=251],['waiting',(x:any)=>x.state.Telemetry.LastRoundUnixMilliseconds=999500],
]as const)test('closed/deferred state '+status+' performs no mutation',async()=>{const x=await setup();change(x);assert.equal((await x.run()).status,status);assert.equal(x.applies(),0);});
test('first future report waits, source regression or disappearing history fails',async()=>{
 const x=await setup();x.clock(999999);assert.equal((await x.run()).status,'waiting');x.clock(1000000);await x.run();x.clock(1001000);
 x.rows.get('BOOTSTRAP').sequence=-1;await assert.rejects(x.run(),/regressed/);assert.equal(x.applies(),1);
});
test('cost cannot regress or contain fractional microdollars',async()=>{
 const x=await setup();x.state.LastEstimatedCostUsd=0.01;await assert.rejects(x.run(9999));await assert.rejects(x.run(10000.5));assert.equal(x.applies(),0);
});

async function operating(){const x=await setup();x.state.Campaign.MaximumReservedMicroUsd=167000;
 x.state.Bounds.ReservedOverheadPolicy={SchemaVersion:'14B.reserved-overhead-policy.1',FixedReservedMicroUsd:135324,MaximumMicroUsd:167000,EvidenceHash:hash('operating')};return x;}
test('operating reserve above80% does not turn a fresh duplicate into an incomplete round',async()=>{
 const x=await operating();assert.equal((await x.run(140322)).status,'applied');x.state.LastEstimatedCostUsd=0.140322;
 x.clock(1001000);assert.equal((await x.run(141471)).status,'waiting');assert.equal(x.applies(),1);
 x.clock(1002000);assert.equal((await x.run(142620)).status,'waiting');assert.equal(x.applies(),1);
});
test('full95 stop is forwarded even with duplicate telemetry and discretionary fraction below80',async()=>{
 const x=await operating();await x.run(140322);x.state.LastEstimatedCostUsd=0.140322;x.clock(1001000);
 assert.equal((await x.run(158650)).status,'applied');assert.equal(x.applies(),2);
});
test('lower fixed reserve still forwards discretionary80 threshold without fresh reports',async()=>{
 const x=await operating();x.state.Bounds.ReservedOverheadPolicy.FixedReservedMicroUsd=10000;
 await x.run(20000);x.state.LastEstimatedCostUsd=0.02;x.clock(1001000);
 assert.equal((await x.run(135599)).status,'waiting');assert.equal((await x.run(135600)).status,'applied');
});
test('reserved policy never conceals genuinely stale reports',async()=>{
 const x=await operating();await x.run(140322);x.state.LastEstimatedCostUsd=0.140322;x.clock(1005000);
 assert.equal((await x.run(141471)).status,'applied');
});
