import test from 'node:test';import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';import {releaseHash} from '../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseAuxiliaryPlan} from '../lib/adaptive-release-auxiliary.js';
import {createLaunchCapsuleAuxiliaryPorts,createScientificLaunchPlanAuxiliaryPorts,createScientificRoutingAuxiliaryPorts,resolveLaunchCapsuleReference,resolveScientificLaunchPlanReference} from '../scripts/support/adaptive-release-auxiliary-ports.js';
import {adaptiveReleaseAuxiliaryWriteScope} from '../scripts/support/adaptive-release-aws-session.js';import {upstreamFixture} from './fixtures/scientific-upstream.js';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
const base={schemaVersion:'14B.adaptive-release-auxiliary.1' as const,approvalId:'LOCAL-AUXILIARY-NOT-AUTHORITY',predecessorReceiptHash:releaseHash('predecessor'),issuedAt:900,expiresAt:1900};
test('capsule adapter uses one content-addressed conditional put and versioned full readback',async()=>{
 const account='000000000000',campaignId='v2-local',raw=JSON.stringify({capsule:'local'}),bytes=Buffer.from(raw),hash=contentHash(bytes),key=`adaptive-launch/${campaignId}/${hash.slice(7)}.json`,calls:any[]=[],objects=new Map<string,any>();
 const call:any=async(op:string,input:any)=>{calls.push({op,input});if(op==='s3:get-object'){const o=objects.get(input.Key);if(!o)throw Error('NoSuchKey');return {...o,Body:Buffer.from(o.Body)};}assert.equal(op,'s3:put-object');assert.equal(input.IfNoneMatch,'*');objects.set(input.Key,{VersionId:'v1',ContentLength:bytes.length,ServerSideEncryption:'AES256',Body:bytes});return {VersionId:'v1'};};
 const ports=createLaunchCapsuleAuxiliaryPorts({account,campaignId,raw},call,()=>1000),plan:AdaptiveReleaseAuxiliaryPlan={...base,kind:'launch-capsule',afterPhase:'controller-binding',payloadHash:hash,identityHash:releaseHash({bucket:'<ACCOUNT_ARTIFACT_BUCKET>',key})};
 assert.equal(await ports.inspect(plan),null);const receipt=await ports.put(plan);assert.equal(receipt.payloadHash,hash);assert.equal(calls.filter(x=>x.op==='s3:put-object').length,1);assert.equal((await ports.inspect(plan))?.identityHash,plan.identityHash);
 assert.deepEqual(JSON.parse(await resolveLaunchCapsuleReference({account,campaignId,raw},call)),{key,version:'v1',sha256:hash,bytes:bytes.length});
});
test('launch-plan adapter validates canonical plan and publishes to its scientific content address',async()=>{
 const f=launchFixtureV2(),raw=JSON.stringify(f.plan),bytes=Buffer.from(raw),hash=contentHash(bytes),key=`scientific-v2/launch-plans/${f.plan.campaignId}/${hash.slice(7)}.json`,objects=new Map<string,any>(),calls:any[]=[];
 const call:any=async(op:string,input:any)=>{calls.push({op,input});if(op==='s3:get-object'){const o=objects.get(input.Key);if(!o)throw Error('NoSuchKey');return {...o,Body:Buffer.from(o.Body)};}assert.equal(op,'s3:put-object');assert.equal(input.IfNoneMatch,'*');objects.set(input.Key,{VersionId:'v-plan',ContentLength:bytes.length,ServerSideEncryption:'AES256',Body:bytes});return{VersionId:'v-plan'};};
 const ports=createScientificLaunchPlanAuxiliaryPorts({account:f.plan.account,raw},call,()=>1000),plan:AdaptiveReleaseAuxiliaryPlan={...base,kind:'scientific-launch-plan',afterPhase:'release-baseline',payloadHash:hash,identityHash:releaseHash({bucket:'<ACCOUNT_ARTIFACT_BUCKET>',key})};
 assert.equal(await ports.inspect(plan),null);assert.equal((await ports.put(plan)).payloadHash,hash);assert.equal(calls.filter(x=>x.op==='s3:put-object').length,1);assert.equal((await ports.inspect(plan))?.identityHash,plan.identityHash);
 assert.deepEqual(await resolveScientificLaunchPlanReference({account:f.plan.account,raw},call),{key,version:'v-plan',sha256:hash,bytes:bytes.length});
});
test('routing adapter conditionally writes exact sealed row and strongly reads it back',async()=>{
 const f=upstreamFixture(),calls:any[]=[];let saved:any;const call:any=async(op:string,input:any)=>{calls.push({op,input});if(op==='dynamodb:get-item')return saved?{Item:saved}:{};assert.equal(op,'dynamodb:put-item');adaptiveReleaseAuxiliaryWriteScope(f.profile.account,op,input);saved=input.Item;return{};};
 const ports=createScientificRoutingAuxiliaryPorts({profile:f.profile,row:f.row},call,()=>1000),plan:AdaptiveReleaseAuxiliaryPlan={...base,kind:'scientific-upstream-routing',afterPhase:'upstream-iam',payloadHash:releaseHash(f.row),identityHash:releaseHash({table:'adaptive-rho-dev-control-metadata',pk:f.row.pk,sk:f.row.sk})};
 assert.equal(await ports.inspect(plan),null);assert.equal((await ports.put(plan)).payloadHash,plan.payloadHash);assert.equal(calls.filter(x=>x.op==='dynamodb:put-item').length,1);assert.deepEqual((await ports.inspect(plan))?.identityHash,plan.identityHash);
});
