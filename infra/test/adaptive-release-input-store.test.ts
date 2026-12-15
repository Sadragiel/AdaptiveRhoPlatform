import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {AdaptiveReleaseInputStore} from '../scripts/support/adaptive-release-input-store.js';
import {bindingFixture} from './fixtures/adaptive-binding-release.js';
import {composeAdaptiveReleasePhase} from '../scripts/support/adaptive-release-phase-factory.js';
import {executionCutoverSimulator} from './fixtures/adaptive-execution-cutover.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';

test('frozen phase input survives restart without new live inventory or raw account IDs',()=>{
  const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),input=bindingFixture(false),store=new AdaptiveReleaseInputStore(directory);
  const hash=store.capture('controller-binding',input);
  assert.equal(store.capture('controller-binding',input),hash);
  const text=readFileSync(join(directory,readdirSync(directory)[0]),'utf8');assert(!text.includes(input.account));
  const restored=new AdaptiveReleaseInputStore(directory).load('controller-binding',hash,input.account);
  assert.equal(composeAdaptiveReleasePhase('controller-binding',restored).inputHash,hash);
  assert.throws(()=>store.load('controller-binding',hash,'111111111111'));
});
test('corruption and caller mutation cannot replace a frozen snapshot',()=>{
  const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),input=bindingFixture(false),store=new AdaptiveReleaseInputStore(directory);
  const hash=store.capture('controller-binding',input);
  const file=join(directory,readdirSync(directory)[0]);writeFileSync(file,readFileSync(file,'utf8').slice(0,-3));
  assert.throws(()=>store.load('controller-binding',hash,input.account));
  assert.throws(()=>store.capture('controller-binding',input));
});
test('opaque revision UUID digits round-trip separately from the account binding',()=>{
  const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),input=bindingFixture(false),store=new AdaptiveReleaseInputStore(directory);
  input.before.Metadata={RevisionId:`aaaaaaaa-bbbb-cccc-dddd-${input.account}`,OtherRevisionId:'eeeeeeee-ffff-aaaa-bbbb-123456789012'};
  const hash=store.capture('controller-binding',input),file=join(directory,readdirSync(directory)[0]),raw=readFileSync(file,'utf8');
  assert(!raw.includes(input.account));assert(!raw.includes('123456789012'));assert(raw.includes('<ACCOUNT_ID>'));assert(raw.includes('<TWELVE_DIGITS:'));
  const restored=new AdaptiveReleaseInputStore(directory).load('controller-binding',hash,input.account);
  assert.equal(restored.before.Metadata.RevisionId,`aaaaaaaa-bbbb-cccc-dddd-${input.account}`);
  assert.equal(restored.before.Metadata.OtherRevisionId,'eeeeeeee-ffff-aaaa-bbbb-123456789012');
  assert.equal(composeAdaptiveReleasePhase('controller-binding',restored).inputHash,hash);
});
test('approved timing byte records survive a cold frozen-input restart as Uint8Array',()=>{
  const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),input=bindingFixture(),store=new AdaptiveReleaseInputStore(directory);
  const before=Object.fromEntries(Object.entries(input.timingDecision!).map(([key,value])=>[key,Buffer.from(value)])),hash=store.capture('controller-binding',input);
  const restored=new AdaptiveReleaseInputStore(directory).load('controller-binding',hash,input.account) as typeof input;
  assert.deepEqual(Object.keys(restored.timingDecision!).sort(),['decision','operating','prior']);
  for(const [key,value] of Object.entries(restored.timingDecision!)){
    assert(value instanceof Uint8Array);assert.deepEqual(Buffer.from(value),before[key]);
  }
  assert.equal(composeAdaptiveReleasePhase('controller-binding',restored).inputHash,hash);
});
test('malformed timing byte records fail closed before composer materialization',()=>{
  const mutations:[string,(record:any)=>void][]=[
    ['missing field',record=>{delete record.redactedInput.timingDecision.operating;}],
    ['extra field',record=>{record.redactedInput.timingDecision.extra={0:1};}],
    ['array encoding',record=>{record.redactedInput.timingDecision.decision=[1,2];}],
    ['invalid byte',record=>{record.redactedInput.timingDecision.decision['0']=256;}],
    ['fractional byte',record=>{record.redactedInput.timingDecision.decision['0']=1.5;}],
    ['sparse record',record=>{delete record.redactedInput.timingDecision.decision['1'];}],
    ['oversized index',record=>{record.redactedInput.timingDecision.decision['1000000']=1;}],
  ];
  for(const [name,mutate] of mutations){
    const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),input=bindingFixture(),store=new AdaptiveReleaseInputStore(directory),hash=store.capture('controller-binding',input),file=join(directory,readdirSync(directory)[0]);
    const record=JSON.parse(readFileSync(file,'utf8'));mutate(record);writeFileSync(file,JSON.stringify(record)+'\n');
    assert.throws(()=>new AdaptiveReleaseInputStore(directory).load('controller-binding',hash,input.account),/./,name);
  }
});
test('historical execution-cutover recovery is isolated from ordinary load and hash-bound on both representations',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'adaptive-input-')),f=await executionCutoverSimulator(),historical=structuredClone(f.c.input);
  for(const [id,resource] of Object.entries<any>(historical.before.Resources))if(resource.Type==='AWS::Lambda::Version'&&id.startsWith('Adaptive')){
    historical.retained[id].Configuration.LastModified='2026-09-24T18:44:18.000+0000';
    historical.retained[id].Configuration.RevisionId='historical-'+id;
  }
  for(const [name,snapshot] of Object.entries<any>(historical.cutover.snapshots)){
    snapshot.function.Configuration.LastModified='2026-09-24T18:44:18.000+0000';snapshot.function.Configuration.RevisionId='snapshot-'+name;
  }
  historical.cutover.launchFunction.Configuration.LastModified='2026-10-02T16:44:41.000+0000';historical.cutover.launchFunction.Configuration.RevisionId='historical-launch';
  const historicalInputHash=releaseHash(historical),normalizedInputHash=f.c.inputHash,
    redactedInput=JSON.parse(JSON.stringify(historical).replaceAll(f.input.account,'<ACCOUNT_ID>')),
    record={schemaVersion:'14B.release-input.1',phase:'execution-cutover',inputHash:historicalInputHash,redactedInput};
  writeFileSync(join(directory,`execution-cutover-${historicalInputHash.slice(7)}.json`),JSON.stringify(record)+'\n');
  const store=new AdaptiveReleaseInputStore(directory);
  assert.throws(()=>store.load('execution-cutover',historicalInputHash,f.input.account),/composer\/source incompatibility/);
  assert.deepEqual(store.loadExecutionCutoverCompletionRecovery(historicalInputHash,f.input.account,{historicalInputHash,normalizedInputHash}),historical);
  assert.throws(()=>store.loadExecutionCutoverCompletionRecovery(historicalInputHash,f.input.account,
    {historicalInputHash,normalizedInputHash:releaseHash('wrong')}),/normalization changed/);
  assert.throws(()=>store.loadExecutionCutoverCompletionRecovery(historicalInputHash,f.input.account,
    {historicalInputHash:releaseHash('wrong'),normalizedInputHash}),/historical execution-cutover input changed/);
});
