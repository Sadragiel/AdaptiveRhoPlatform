import test from 'node:test';
import assert from 'node:assert/strict';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {encode,hash,signal} from './fixtures/adaptive-admission.js';
import {boundAdaptiveLaunch,parseAdaptiveLaunchEnvelope} from '../lib/adaptive-launch-coordinator.js';
import {AdaptiveRuntimeRegistry} from '../lib/adaptive-runtime-registry.js';

test('complete local orchestration: one debit with inline registry, readiness, activation, one send',async()=>{
 const t=await launchFixture(),prior=t.f.get('MONTH#1970-01','EXECUTION_RESERVATIONS')!.reserved_micro_usd;
 const noObjects=async()=>{throw Error('atomic registry must not use S3');};
 t.ports.registry=new AdaptiveRuntimeRegistry(t.f.client,'synthetic',{read:noObjects,putIfAbsent:noObjects});
 const result=await t.run();
 assert.equal(result.schemaVersion,'14B.adaptive-controller-started.1');assert.equal(t.f.effects.sends,1);assert.equal(t.counts.evidence,1);assert.equal(t.counts.sleeps,1);
 assert.deepEqual(t.counts.phases,['LAUNCH_IDENTITY','LAUNCH_SERVICE_EVIDENCE','LAUNCH_PARENT','LAUNCH_PREPARATION','LAUNCH_CONTROLLER_DEFINITION','LAUNCH_ADMISSION','LAUNCH_REGISTRY','LAUNCH_WATCHDOG','LAUNCH_CONTROLLER_START']);
 assert.equal(t.f.get('MONTH#1970-01','EXECUTION_RESERVATIONS')!.reserved_micro_usd,prior+100000);
 assert.equal(t.f.get(t.a.pk,'RUNTIME_BINDING')!.version,'14B.adaptive-runtime-binding.2');
 assert.equal(t.f.get(t.a.ak,'GRANT')!.adaptive_launch_enabled,true);assert.ok(t.f.get(t.a.pk,'ADAPTIVE_CONTROLLER_START_ACK'));
 assert.ok(!encode([...t.f.rows.values()]).includes(t.f.token));await assert.rejects(t.run());assert.equal(t.f.effects.sends,1);
 assert.equal(t.f.get('MONTH#1970-01','EXECUTION_RESERVATIONS')!.reserved_micro_usd,prior+100000);
});
test('existing or conflicting registry fences the entire admission without a debit',async()=>{
 const t=await launchFixture(),pk=t.a.pk,sk='RUNTIME_BINDING';
 t.f.rows.set(encode([pk,sk]),{pk,sk,canonical:'conflict'});
 const before=encode([...t.f.rows.values()]);
 await assert.rejects(t.run(),/conditional/);
 assert.equal(encode([...t.f.rows.values()]),before);
 assert.equal(t.f.effects.sends,0);
});
for(const kind of ['foreign','token','function','time','registration','evidence','workflow'] as const)test('launch rejects '+kind+' before budget debit',async()=>{
 const t=await launchFixture(),before=encode([...t.f.rows.values()]);
 if(kind==='foreign')t.event.executionArn+='x';if(kind==='token')delete t.event.work.task_token;if(kind==='function')t.context.functionVersion='2';
 if(kind==='time')t.event.enteredTime=new Date(0).toISOString();if(kind==='registration')t.envelope.parentRegistrationIdentityHash=hash('wrong');
 if(kind==='evidence')t.ports.verifyEvidence=async()=>{throw Error('financial audit failed');};
 if(kind==='workflow')t.ports.transport={...t.ports.transport,describe:async arn=>({arn,definition:'{}',type:'STANDARD',status:'ACTIVE'})};
 await assert.rejects(t.run());assert.equal(encode([...t.f.rows.values()]),before);assert.equal(t.f.effects.sends,0);
});
test('stable parent identity excludes registration timestamp but binds reviewed registration inputs',async()=>{
 const t=await launchFixture(),first=t.envelope.parentRegistrationIdentityHash;
 t.a.f.snapshot.registration.registeredAt+=1;t.a.f.snapshot.registration.month='1970-02';
 assert.equal(t.envelope.parentRegistrationIdentityHash,first);
 const u=await launchFixture();u.a.f.snapshot.registration.deadline+=1;
 await assert.rejects(u.run(),/registration changed/);
});
test('service-normalized controller object order is accepted but semantic drift remains rejected',async()=>{
 const t=await launchFixture(),describe=t.ports.transport.describe,observed=await describe(t.envelope.controllerWorkflowArn,signal),
  definition=JSON.parse(observed.definition),reordered=Object.fromEntries(Object.entries(definition).reverse());
 t.ports.transport={...t.ports.transport,describe:async arn=>({...await describe(arn,signal),definition:JSON.stringify(reordered)})};
 const result=await t.run();assert.equal(result.schemaVersion,'14B.adaptive-controller-started.1');
 const u=await launchFixture(),base=u.ports.transport.describe,live=await base(u.envelope.controllerWorkflowArn,signal),changed=JSON.parse(live.definition);
 changed.StartAt='SemanticDrift';u.ports.transport={...u.ports.transport,describe:async arn=>({...await base(arn,signal),definition:JSON.stringify(changed)})};
 await assert.rejects(u.run(),/deployed controller differs/);assert.equal(u.f.effects.sends,0);
});
test('readiness exhaustion leaves funded grant disarmed; errors are not polled',async()=>{
 const t=await launchFixture();t.ports.sleep=async(ms)=>{t.counts.sleeps++;t.f.effects.now+=ms/1000;};
 await assert.rejects(t.run(),/readiness/);assert.equal(t.counts.sleeps,12);assert.equal(t.f.get(t.a.ak,'GRANT')!.adaptive_launch_enabled,false);assert.equal(t.f.effects.sends,0);
 const u=await launchFixture();u.ports.sleep=async()=>{throw Object.assign(Error('denied'),{name:'AccessDenied'});};
 await assert.rejects(u.run(),{name:'AccessDenied'});assert.equal(u.f.effects.sends,0);assert.equal(u.f.get(u.a.ak,'GRANT')!.adaptive_launch_enabled,false);
});
test('parent cancellation while awaiting health does not activate or send',async()=>{
 const t=await launchFixture(),sleep=t.ports.sleep;t.ports.sleep=async(ms,s)=>{await sleep(ms,s);t.a.f.snapshot.state.cancelled=true;};
 await assert.rejects(t.run());assert.equal(t.f.effects.sends,0);assert.equal(t.f.get(t.a.ak,'GRANT')!.adaptive_launch_enabled,false);
});
test('envelope immutable across trusted verifier callback; hashes alone do not bypass verifier',async()=>{
 const t=await launchFixture();t.ports.verifyEvidence=async copy=>{copy.financial.maximumAdditionalMicroUsd=1;copy.profile.parentCampaign='v2-other';};
 await t.run();assert.equal(t.f.effects.sends,1);
 for(const mutate of [(e:any)=>{e.financial.expiresAt+=43200;},(e:any)=>{e.profile.adaptiveCampaign='foreign';},(e:any)=>{e.specification.watchdog.existingCampaigns=[{}];},
  (e:any)=>{e.financial.maximumAdditionalMicroUsd=1000000;},(e:any)=>{e.producerImageDigest='bad';},(e:any)=>{e.invokerArn+='\n';},(e:any)=>{e.unreviewed=true;}]){
  const e=structuredClone(t.envelope);mutate(e);assert.throws(()=>parseAdaptiveLaunchEnvelope(encode(e),hash(e)));
 }
 const handler=boundAdaptiveLaunch(encode(t.envelope),hash(t.envelope),t.ports,()=>t.f.effects.now);
 await assert.rejects(()=>handler({...t.event,envelope:t.envelope},t.context,signal));
});
