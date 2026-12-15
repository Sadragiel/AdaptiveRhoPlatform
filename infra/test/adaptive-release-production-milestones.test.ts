import test from 'node:test';import assert from 'node:assert/strict';
import {createAdaptiveReleaseProductionMilestones,requireControllerBindingMilestone,requireUpstreamIamMilestone} from '../scripts/support/adaptive-release-production-milestones.js';
import {upstreamFixture} from './fixtures/scientific-upstream.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {AdaptiveReleaseInputStore} from '../scripts/support/adaptive-release-input-store.js';
import {AdaptiveReleaseEvidenceJournal} from '../scripts/support/adaptive-release-file-journal.js';
import {adaptiveLaunchDeploymentCapsule,adaptiveLaunchSelf} from '../lib/adaptive-launch-capsule.js';

test('production milestone source rejects noncanonical evidence without AWS calls',async()=>{
  const calls:string[]=[],source:any={schemaVersion:'14B.adaptive-release-milestone-source.2',account:'000000000000',launchPlanRaw:'{ }',
    parentWorkflowExecutionArn:'x',parentRegistration:{campaignId:'v2-x',configurationHash:'sha256:'+'a'.repeat(64),envelope:{},rates:{},deadline:1},upstreamProfile:{account:'000000000000',campaignId:'v2-x'},
    specification:{},options:{},budget:{},financialEvidenceRaw:'{}',financial:{observedAt:1,expiresAt:2,observedAccountCostMicroUsd:0,parentReservedMicroUsd:1,maximumAdditionalMicroUsd:1},
    installed:{hostCodeHash:'sha256:'+'b'.repeat(64),hostRuntimeManifestHash:'sha256:'+'c'.repeat(64),ratesEvidenceHash:'sha256:'+'d'.repeat(64)}};
  assert.throws(()=>createAdaptiveReleaseProductionMilestones(source,{input(){throw Error('input')},readback(){throw Error('readback')}},async op=>{calls.push(op);return{}},()=>1),/canonical/);
  assert.deepEqual(calls,[]);
});

test('production milestone factory validates the complete upstream profile and keeps construction inert',async()=>{
  const calls:string[]=[],f=upstreamFixture(),plan=readFileSync(resolve(__dirname,'../../artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json'),'utf8').trim(),parsed=JSON.parse(plan),
    upstreamProfile={...f.profile,account:parsed.account,campaignId:parsed.campaignId,configurationHash:parsed.configurationHash,
      validator:{...f.profile.validator,functionArn:f.profile.validator.functionArn.replace(f.profile.account,parsed.account)},
      completion:Object.fromEntries(Object.entries(f.profile.completion).map(([k,v])=>[k,String(v).replace(f.profile.account,parsed.account)])),
      plan:{key:`scientific-v2/launch-plans/${parsed.campaignId}/${contentHash(Buffer.from(plan)).slice(7)}.json`,version:'local-test-version',sha256:contentHash(Buffer.from(plan)),bytes:Buffer.byteLength(plan)}},
    h=(c:string)=>'sha256:'+c.repeat(64),source:any={
    schemaVersion:'14B.adaptive-release-milestone-source.2',account:parsed.account,launchPlanRaw:plan,upstreamProfile,
    parentWorkflowExecutionArn:`arn:aws:states:us-east-1:${parsed.account}:execution:adaptive-rho-dev-scientific-v2:local`,
    parentRegistration:{campaignId:parsed.campaignId,configurationHash:parsed.configurationHash,envelope:{},rates:{},deadline:2000},
    specification:{campaign:'adaptive-local'},options:{},budget:{},financialEvidenceRaw:'{}',
    financial:{observedAt:1,expiresAt:2,observedAccountCostMicroUsd:0,parentReservedMicroUsd:1,maximumAdditionalMicroUsd:1},
    installed:{hostCodeHash:h('b'),hostRuntimeManifestHash:h('c'),ratesEvidenceHash:h('d')}};
  const milestones=createAdaptiveReleaseProductionMilestones(source,{input(){throw Error('input')},readback(){throw Error('readback')}},async op=>{calls.push(op);return{}},()=>1);
  const recipe=await milestones.plan({} as any);
  assert.equal(recipe.payloadHash,contentHash(Buffer.from(plan)));assert.deepEqual(calls,[]);
  const malformed=structuredClone(source);malformed.upstreamProfile.validator.functionArn='not-an-arn';
  assert.throws(()=>createAdaptiveReleaseProductionMilestones(malformed,{input(){throw Error('input')},readback(){throw Error('readback')}},async (_op:any)=>{throw Error('AWS must not be called')},()=>1));
  assert.deepEqual(calls,[]);
});

test('controller milestone accepts only current or coordinator-verified historical completion',()=>{
  const receipt:any={templateHash:'sha256:'+'a'.repeat(64)},context:any={completed:{},historicalCompleted:{}};
  assert.equal(requireControllerBindingMilestone({...context,completed:{'controller-binding':receipt}}),receipt);
  assert.equal(requireControllerBindingMilestone({...context,historicalCompleted:{'controller-binding':receipt}}),receipt);
  assert.throws(()=>requireControllerBindingMilestone(context),/controller binding incomplete/);
});

test('upstream IAM milestone accepts only current or coordinator-verified historical completion',()=>{
  const receipt:any={templateHash:'sha256:'+'a'.repeat(64)},context:any={completed:{},historicalCompleted:{}};
  assert.equal(requireUpstreamIamMilestone({...context,completed:{'upstream-iam':receipt}}),receipt);
  assert.equal(requireUpstreamIamMilestone({...context,historicalCompleted:{'upstream-iam':receipt}}),receipt);
  assert.throws(()=>requireUpstreamIamMilestone(context),/upstream IAM incomplete/);
});

test('production launch capsule pins the exact canonical service review before late binding',async()=>{
  const root=resolve(__dirname,'../..'),proposal=resolve(root,'artifacts/pre-pilot/adaptive-release-launch-binding-continuation-proposal-0dcc98d0-2514-4bd3-8e76-f051f97d2235'),
    live=resolve(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-launch-binding-continuation-20260927161527'),packet=JSON.parse(readFileSync(resolve(proposal,'packet.json'),'utf8')),
    historical=packet.run.historicalDependencies['controller-binding'],historicalUpstream=packet.run.historicalDependencies['upstream-iam'],
    inputs=new AdaptiveReleaseInputStore(resolve(live,'inputs')),
    evidence=new AdaptiveReleaseEvidenceJournal(resolve(live,'evidence')),controllerInput=inputs.load('controller-binding',historical.plan.inputHash,packet.account),
    upstreamInput=inputs.load('upstream-iam',historicalUpstream.plan.inputHash,packet.account),
    controllerReadback=evidence.loadPhaseReadback('controller-binding',historical.completion,packet.account);let body:Buffer|undefined;
  const milestones=createAdaptiveReleaseProductionMilestones(packet.milestones,{input(phase){return phase==='upstream-iam'?upstreamInput:controllerInput;},readback(){return controllerReadback;}},
    async(op,input:any)=>{if(op==='s3:put-object'){body=Buffer.from(input.Body);return{VersionId:'local-version'};}if(op==='s3:get-object'&&body)return{Body:body,ContentLength:body.length,ServerSideEncryption:'AES256',VersionId:'local-version'};throw Error('unexpected call: '+op);},
    ()=>packet.run.group.issuedAt),context:any={group:packet.run.group,phase:'launch-binding',stackHashes:packet.run.group.initialStackHashes,completed:{},completedPlans:{},
      historicalCompleted:{'controller-binding':historical.completion},historicalPlans:{'controller-binding':historical.plan},dependencyReceipts:{},auxiliaryReceipts:{}},
    recipe=await milestones.launch(context),plan:any={schemaVersion:'14B.adaptive-release-auxiliary.1',kind:'launch-capsule',approvalId:packet.run.group.approvalId,
      afterPhase:'controller-binding',predecessorReceiptHash:'sha256:'+'1'.repeat(64),payloadHash:recipe.payloadHash,identityHash:recipe.identityHash,
      issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt};
  await recipe.ports.put(plan);assert(body);const capsule=JSON.parse(body!.toString('utf8')),envelope=JSON.parse(capsule.envelope),review=JSON.parse(capsule.serviceReview);
  assert.equal(envelope.invokerArn,adaptiveLaunchSelf);assert.equal(review.invokerArn,adaptiveLaunchSelf);
  assert.equal(envelope.financial.serviceBoundsHash,contentHash(Buffer.from(capsule.serviceReview)));
  const unboundEnvelope=structuredClone(envelope);delete unboundEnvelope.invokerArn;unboundEnvelope.financial.serviceBoundsHash='sha256:'+'0'.repeat(64);
  const unboundReview=structuredClone(review);delete unboundReview.invokerArn;
  assert.throws(()=>adaptiveLaunchDeploymentCapsule(unboundEnvelope,capsule.financialEvidence,JSON.stringify(unboundReview)),/unreviewed launch capsule source/);
  const routing=await milestones.routing({...context,historicalCompleted:{...context.historicalCompleted,'upstream-iam':historicalUpstream.completion}});
  assert.match(routing.payloadHash,/^sha256:[a-f0-9]{64}$/);
});
