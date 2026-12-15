import test from 'node:test';import assert from 'node:assert/strict';
import {parseScientificUpstreamProfileV2,parseScientificUpstreamBindingV2,scientificUpstreamRegistryItemV2,readScientificUpstreamRegistryItemV2,scientificUpstreamKinds} from '../lib/scientific-upstream-registry-v2.js';
import {makeRegisteredScientificUpstreamV2,scientificUpstreamRegistryReadTimingV2} from '../lib/scientific-upstream-host-v2.js';
import {makeScientificControllerHostV2} from '../lib/scientific-controller-host-v2.js';
import {upstreamFixture,encode,hash} from './fixtures/scientific-upstream.js';
import {scientificStagesV2,scientificWorkKeyV2,type ScientificStageV2} from '../lib/scientific-work-contract-v2.js';

test('registry read timing tolerates a cold connection with one read-only SDK retry',()=>{
 assert.deepEqual(scientificUpstreamRegistryReadTimingV2,{connectionTimeoutMs:5000,requestTimeoutMs:15000,abortAfterMs:20000,maxAttempts:2});
 assert(Object.isFrozen(scientificUpstreamRegistryReadTimingV2));
});

test('profile has no cyclic self/peer/controller-workflow version and row binds observed full grants',()=>{
 const f=upstreamFixture();assert.deepEqual(parseScientificUpstreamProfileV2(f.profileRaw,f.profileHash),f.profile);
 assert.deepEqual(parseScientificUpstreamBindingV2(f.profile,encode(f.binding)),f.binding);
 assert.deepEqual(readScientificUpstreamRegistryItemV2(f.profile,f.row),f.binding);
 assert(!f.profileRaw.includes('scientific-controller:')&&!f.profileRaw.includes('scientific-observer:')&&!f.profileRaw.includes('scientific-dispatcher:')&&!f.profileRaw.includes('scientific-launch:'));
 assert.equal(f.row.pk,'SCIENTIFIC_UPSTREAM_RUNTIME#'+f.profile.campaignId);assert.equal(f.row.state,'SEALED');
 assert.equal((f.row as any).funded,undefined);assert.equal((f.row as any).launchAuthorized,undefined);
});
for(const kind of ['pin','extra','campaign','planVersion','validator','completion','whitespace','scopeHash'])test('profile rejects '+kind,()=>{
 const f=upstreamFixture(),p:any=structuredClone(f.profile);let pin=f.profileHash;
 if(kind==='pin')pin=hash('other');if(kind==='extra')p.authorized=true;if(kind==='campaign')p.campaignId+='\n';if(kind==='planVersion')p.plan.version='PENDING';
 if(kind==='validator')p.validator.functionArn+='\n';if(kind==='completion')p.completion.finalizerArn+='\n';if(kind==='scopeHash')p.scopeHash='other';
 const raw=kind==='whitespace'?JSON.stringify(p,null,2):encode(p);if(kind!=='pin')pin=hash(p);
 assert.throws(()=>parseScientificUpstreamProfileV2(raw,pin));
});
for(const kind of ['profile','campaign','configuration','scope','validator','completion','plan','observerPlan','foreign','unqualified','extra'])test('binding rejects '+kind,()=>{
 const f=upstreamFixture(),b:any=structuredClone(f.binding);
 if(kind==='profile')b.profileHash=hash('bad');if(kind==='campaign')b.dispatcher.observer.campaignId='v2-other';if(kind==='configuration')b.launch.configurationHash=hash('bad');
 if(kind==='scope')b.dispatcher.observer.scopeHash=hash('bad');if(kind==='validator')b.dispatcher.observer.pin.codeHash=hash('bad');
 if(kind==='completion')b.dispatcher.observer.completion.finalizerArn+='9';if(kind==='plan')b.launch.plan.version='different';
 if(kind==='observerPlan')b.launch.observerPlan.functionArn+='9';if(kind==='foreign')b.launch.controllerArn=b.launch.controllerArn.replace('000000000000','111111111111');
 if(kind==='unqualified')b.launch.workflowArn=b.launch.workflowArn.replace(/:[0-9]+$/,'');if(kind==='extra')b.funded=true;
 assert.throws(()=>parseScientificUpstreamBindingV2(f.profile,encode(b)));assert.throws(()=>scientificUpstreamRegistryItemV2(f.profile,b));
});
for(const kind of ['absent','pk','sk','unsealed','hash','version','extra','body'])test('registry rejects '+kind,()=>{
 const f=upstreamFixture(),r:any=structuredClone(f.row);
 if(kind==='pk')r.pk+='other';if(kind==='sk')r.sk='other';if(kind==='unsealed')r.state='DRAFT';if(kind==='hash')r.digest=hash('bad');if(kind==='version')r.version='other';
 if(kind==='extra')r.approved=true;if(kind==='body'){r.canonical='{}';r.digest=hash({});}
 assert.throws(()=>readScientificUpstreamRegistryItemV2(f.profile,kind==='absent'?undefined:r));
});
for(const kind of scientificUpstreamKinds)test('registered '+kind+' resolves once, closes reader, then delegates exact event/grant to existing boundary',async()=>{
 const f=upstreamFixture(kind),order:string[]=[],host=makeRegisteredScientificUpstreamV2(kind,f.profileRaw,f.profileHash,
  p=>{assert.deepEqual(p,f.profile);order.push('reader');return {read:async()=>{order.push('read');return f.row;},close:()=>order.push('close')};},
  (k,b)=>{order.push('delegate');assert.equal(k,kind);assert.deepEqual(b,f.binding);return async(e,c)=>{assert.deepEqual(e,f.event);assert.equal(c,f.context);return 'LEGACY_HOST';};},()=>f.now);
 assert.equal(await host(f.event,f.context),'LEGACY_HOST');assert.deepEqual(order,['reader','read','close','delegate']);
});
for(const kind of ['foreign','unqualified','contextVersion','unknownStage','execution','reduction','oversized','remaining','extra'])test('host rejects '+kind+' before registry/network',async()=>{
 const f=upstreamFixture('dispatcher');let reads=0,delegates=0;
 const host=makeRegisteredScientificUpstreamV2('dispatcher',f.profileRaw,f.profileHash,()=>{reads++;throw Error('must not read');},()=>{delegates++;throw Error('must not delegate');},()=>f.now);
 if(kind==='foreign')f.event.work.experiment_id='v2-other';if(kind==='unqualified')f.context.invokedFunctionArn=f.context.invokedFunctionArn.replace(/:[0-9]+$/,'');
 if(kind==='contextVersion')f.context.functionVersion='999';if(['unknownStage','execution','reduction'].includes(kind))f.event.work.task_class=kind;
 if(kind==='oversized')f.event.enteredTime='x'.repeat(200000);if(kind==='remaining')f.context.getRemainingTimeInMillis=()=>7000;if(kind==='extra')f.event.override={};
 await assert.rejects(host(f.event,f.context));assert.equal(reads,0);assert.equal(delegates,0);
});
test('collector/nonzero launch slots and observer attempts outside bound are disabled before any read',async()=>{
 for(const kind of ['controller','observer'] as const){const f=upstreamFixture(kind);let reads=0;
  const host=makeRegisteredScientificUpstreamV2(kind,f.profileRaw,f.profileHash,()=>{reads++;throw Error('no');});
  for(const change of kind==='controller'?[{operation:'collect'},{index:1}]:[{attempt:-1},{attempt:64}])await assert.rejects(host({...f.event,...change},f.context));assert.equal(reads,0);}
});
test('missing/corrupt/expired/foreign registry never invokes delegate; denied reads remain identifiable at the adapter boundary',async()=>{
 for(const problem of ['missing','expired','future','clock','version','denied','hash']){const f=upstreamFixture();let reads=0,closes=0,delegates=0;
  if(problem==='version'){f.binding.launch.controllerArn+='9';f.row=scientificUpstreamRegistryItemV2(f.profile,f.binding);}if(problem==='hash')f.row.digest=hash('other');
  const host=makeRegisteredScientificUpstreamV2('controller',f.profileRaw,f.profileHash,()=>({read:async()=>{reads++;
   if(problem==='denied')throw Object.assign(Error(f.event.request.body),{name:'AccessDeniedException'});return problem==='missing'?undefined:f.row;},close:()=>{closes++;}}),
   ()=>{delegates++;throw Error('forbidden');},()=>problem==='expired'?f.binding.launch.deadline:problem==='future'?f.binding.launch.deadline-86401:problem==='clock'?NaN:f.now);
  await assert.rejects(host(f.event,f.context),(e:any)=>!e.message.includes('SYNTHETIC_PRIVATE_TOKEN')&&(problem!=='denied'||e.name==='AccessDeniedException'));
  assert.equal(reads,1);assert.equal(closes,1);assert.equal(delegates,0);
 }
});
test('actual existing controller host is called and retains its scope checks/cleanup',async()=>{
 const f=upstreamFixture(),calls:string[]=[],host=makeRegisteredScientificUpstreamV2('controller',f.profileRaw,f.profileHash,
  ()=>({read:async()=>f.row,close:()=>calls.push('registry-close')}),(_k,b)=>makeScientificControllerHostV2(b.launch,
   ()=>({clients:{} as any,close:()=>calls.push('legacy-close')}),async(_c,g,e)=>{calls.push('legacy-runtime');assert.deepEqual(g,f.binding.launch);assert.deepEqual(e,f.event);return {status:'LAUNCHED'};},()=>f.now),()=>f.now);
 assert.deepEqual(await host(f.event,f.context),{status:'LAUNCHED'});assert.deepEqual(calls,['registry-close','legacy-runtime','legacy-close']);
});


test('commissioned profile accepts only the guarded plan timing and bounded registered stage 5–6 events',async()=>{
 const cases=[
  ['dispatcher','execution'],['dispatcher','reduction'],['observer','execution'],['observer','reduction'],
  ['controller','execution','launch',0],['controller','execution','launch',1],['controller','execution','collect',47],
  ['controller','reduction','launch',0],
 ] as const;
 for(const [kind,stage,operation,index] of cases){
  const f=upstreamFixture(kind),campaign='v2-pilot-registered-fixture',configurationHash=f.profile.configurationHash;
  const base=JSON.parse(encode(f.profile).replaceAll(f.profile.campaignId,campaign));
  const timing={campaign,configurationHash,unitsPerShard:44,unitSeconds:120,workerSeconds:6000,
   workerPreparationAndPublicationSeconds:720,executionCollectionWaitSeconds:140,executionLaunchWorkflowSeconds:6600,
   executionWaitSeconds:110,executionObserverSeconds:6800,executionParentSeconds:7000,parentSeconds:11800};
  const profile={...base,schemaVersion:'14B.scientific-upstream-profile.2',pilotTiming:{version:'14B.pilot-timing.3',timing}};
  const profileRaw=encode(profile),profileHash=hash(profile);
  const binding={...JSON.parse(encode(f.binding).replaceAll(f.profile.campaignId,campaign)),profileHash};
  const row=scientificUpstreamRegistryItemV2(profile,binding);
  const dependencies=scientificStagesV2.slice(0,scientificStagesV2.indexOf(stage)).map((s:ScientificStageV2)=>({
   stage:s,experiment_id:campaign,configuration_hash:configurationHash,key:scientificWorkKeyV2(campaign,configurationHash,s)+'/manifest.json',
   version_id:'test-version',sha256:hash(s)}));
  const work={schema_version:'2.0.0',experiment_id:campaign,configuration_hash:configurationHash,task_class:stage,
   task_token:'fixture',dependencies};
  const event=kind==='dispatcher'?{...f.event,work}:{...f.event,request:{...f.event.request,stage,body:encode(work)}};
  if(kind==='controller')Object.assign(event,{operation,index});
  let reads=0,calls=0;
  const host=makeRegisteredScientificUpstreamV2(kind,profileRaw,profileHash,()=>({read:async()=>{reads++;return row;},close(){}}),
   (registeredKind,registeredBinding)=>async value=>{
    assert.equal(registeredKind,kind);assert.deepEqual(registeredBinding,binding);assert.deepEqual(value,event);calls++;return 'FORWARDED';
   },()=>f.now);
  assert.equal(await host(event,f.context),'FORWARDED');
  if(kind==='controller'){
   for(const patch of [{operation:'launch',index:2},{operation:'collect',index:48},{operation:'collect',index:-1},
    {operation:'collect',index:1.25},...(stage==='reduction'?[{operation:'collect',index:0},{operation:'launch',index:1}]:[])])
    await assert.rejects(host({...event,...patch},f.context));
  }
  assert.equal(reads,1);assert.equal(calls,1);
  for(const bad of [
   {...profile,schemaVersion:'14B.scientific-upstream-profile.1'},
   {...profile,pilotTiming:{version:'14B.pilot-timing.2',timing}},
   {...profile,pilotTiming:{version:'14B.pilot-timing.3',timing:{...timing,configurationHash:hash('other')}}},
  ])assert.throws(()=>parseScientificUpstreamProfileV2(encode(bad),hash(bad)));
 }
});
