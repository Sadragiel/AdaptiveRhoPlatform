import test from 'node:test';
import assert from 'node:assert/strict';
import {AdaptiveControllerStartStore,startAdaptiveControllerOnce} from '../lib/adaptive-controller-start.js';
import {startFixture} from './fixtures/adaptive-start.js';
import {encode,hash,signal} from './fixtures/adaptive-admission.js';
test('one atomic activation plus one workflow send; budget/session/capacity unchanged and token absent',async()=>{
 const f=await startFixture(),before=encode([...f.rows.values()].filter(r=>['SESSION','STATE','CAPACITY','EXECUTION_RESERVATIONS'].includes(r.sk))),result=await f.run();
 assert.equal(result.executionArn,f.loaded.controller.executionArn);assert.equal(f.effects.sends,1);assert.equal(f.effects.writes,2);
 assert.equal(f.get(f.f.ak,'GRANT').adaptive_launch_enabled,true);assert.ok(f.get(f.f.pk,'ADAPTIVE_CONTROLLER_START_ACK'));
 assert.equal(before,encode([...f.rows.values()].filter(r=>['SESSION','STATE','CAPACITY','EXECUTION_RESERVATIONS'].includes(r.sk))));
 assert.ok(!encode([...f.rows.values()]).includes(f.token));await assert.rejects(f.run());assert.equal(f.effects.sends,1);
});
test('four callers produce one start and no duplicate activation',async()=>{const f=await startFixture(),r=await Promise.allSettled(Array.from({length:4},()=>f.run()));
 assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.effects.sends,1);assert.equal(f.effects.writes,2);});
test('lost activation ACK consumes intent and sends zero, including cold retry',async()=>{const f=await startFixture();f.effects.lose=true;
 await assert.rejects(f.run());assert.ok(f.get(f.f.pk,'ADAPTIVE_CONTROLLER_START'));await assert.rejects(f.run());assert.equal(f.effects.sends,0);assert.equal(f.effects.writes,1);});
test('lost StartExecution ACK is sanitized and never grants resend',async()=>{const f=await startFixture();f.effects.failSend=true;
 await assert.rejects(f.run(),e=>!(e as Error).message.includes(f.token));await assert.rejects(f.run());assert.equal(f.effects.sends,1);assert.equal(f.effects.writes,1);});
const changes:Record<string,(f:Awaited<ReturnType<typeof startFixture>>)=>void>={
 stale:f=>{f.effects.now=2000;},lifetime:f=>{f.effects.now=1600;},cancel:f=>{f.f.f.snapshot.state.cancelled=true;},
 health:f=>{f.get('WATCHDOG','HEALTH').adaptive_last_success=1;},scope:f=>{f.get('WATCHDOG','HEALTH').adaptive_scope_hash=hash('wrong');},
 disabled:f=>{f.get(f.f.pk,'ADAPTIVE_BINDING').enabled=false;},global:f=>{f.get('EXECUTION_GLOBAL','CAPACITY').active=1;},
 telemetry:f=>{f.get(f.f.ak,'GRANT').maximum_progress_samples=0;},ancestor:f=>{f.get(f.f.pk,'STAGE_RESULT#selection').artifact_canonical='{}';},
 definition:f=>{f.review.workflowDefinitionHash=hash('wrong');},foreign:f=>{f.review.workflowArn=f.review.workflowArn.replace('000000000000','111111111111');},
 parentRace:f=>{f.effects.before=()=>{f.get(f.f.pk,'STATE').revision++;};},grantRace:f=>{f.effects.before=()=>{f.get(f.f.ak,'GRANT').cancelled=true;};},
 healthRace:f=>{f.effects.before=()=>{f.get('WATCHDOG','HEALTH').adaptive_scope_hash=hash('wrong');};},
};
for(const[name,change]of Object.entries(changes))test('start refuses '+name+' without activation or network send',async()=>{const f=await startFixture();change(f);
 await assert.rejects(f.run());assert.equal(f.effects.writes,0);assert.equal(f.effects.sends,0);assert.equal(f.get(f.f.pk,'ADAPTIVE_CONTROLLER_START'),undefined);});
test('AccessDenied stops before activation and network send',async()=>{const f=await startFixture();f.effects.deny=true;
 await assert.rejects(f.run(),{name:'AccessDeniedException'});assert.equal(f.effects.writes,0);assert.equal(f.effects.sends,0);});
test('changed workflow version/definition rejected before any mutation',async()=>{const f=await startFixture();
 for(const change of [{type:'EXPRESS'},{status:'DELETING'},{definition:'{}'},{arn:f.review.workflowArn+'9'}])await assert.rejects(startAdaptiveControllerOnce(f.store(),f.body,f.context,
  {...f.transport,describe:async arn=>({...await f.transport.describe(arn),...change})},signal));assert.equal(f.effects.writes,0);assert.equal(f.effects.sends,0);});
test('fresh post-claim binding guard rejects cancellation and does not resubmit',async()=>{const f=await startFixture(),store=f.store(),claim=await store.claim(f.body,f.context,signal);
 f.get(f.f.pk,'ADAPTIVE_BINDING').enabled=false;await assert.rejects(store.beforeSend(claim,f.body,signal));assert.equal(f.effects.sends,0);assert.equal(f.effects.writes,1);});
test('review/identity/real callback are required; review is copied and cannot mutate a cold host',async()=>{const f=await startFixture();
 assert.throws(()=>new AdaptiveControllerStartStore(f.client,'synthetic',f.f.binding.parentCampaign,encode(f.review),hash('wrong'),f.registry,{parent:f.f.f.ports.campaign,sessions:f.sessions}));
 await assert.rejects(f.store().claim(f.f.input.body,f.context,signal));await assert.rejects(f.store().claim(f.body,{...f.context,awsRequestId:'event-owned'},signal));
 const store=f.store();f.review.registryHash=hash('changed');await store.claim(f.body,f.context,signal);assert.equal(f.effects.writes,1);
});
