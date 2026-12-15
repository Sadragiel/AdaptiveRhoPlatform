import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';

const account='1'.repeat(12);
const root=resolve(__dirname,'../..');
const oldPath=resolve(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-technical-e2e-20261009081845/inputs/upstream-iam-286b1f722319e0423c240ea776746d102fb8cdb3e2080aa711b4728103ce5453.json');
const profilePath=resolve(root,'artifacts/research-fast-path/20261009-simplified-path/step4-active-registered-hosts-proposal-v3-20261010/profile.redacted.json');
const load=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const versions={
  controller:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:6`,
  observer:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:5`,
  dispatcher:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:7`,
  observerWorkflow:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:5`,
  launchWorkflow:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:6`,
};
const window={now:1800000000,deadline:1800050000,rateExpiry:1800053600,rateId:'test-rounded-upper'};
function fixture(){
  const old=load(oldPath).redactedInput;
  // Historical hash was bound to the real account before redaction. Rebind only
  // this local test fixture to its synthetic account; production must not do so.
  old.binding.profileHash=contentHash(Buffer.from(JSON.stringify(old.profile)));
  return {oldProfile:old.profile,oldBinding:old.binding,nextProfile:load(profilePath)};
}

test('new route binds exact qualified versions and bounded fresh window',()=>{
  const f=fixture();const result=planResearchFastPathRouting(f.oldProfile,f.oldBinding,f.nextProfile,versions,window);
  assert.equal(result.item.pk,'SCIENTIFIC_UPSTREAM_RUNTIME#v2-adaptive-e2e-20261009125600');
  assert.equal(result.binding.dispatcher.dispatcherArn,versions.dispatcher);
  assert.equal(result.binding.launch.controllerArn,versions.controller);
  assert.equal(result.binding.launch.workflowArn,versions.launchWorkflow);
  assert.equal(result.binding.launch.observerPlan.workflowVersionArn,versions.observerWorkflow);
  assert.equal(result.binding.launch.deadline,window.deadline);
  assert.equal(result.binding.launch.otherServicesMicroUsd,419000);
  assert.equal(result.binding.dispatcher.observer.availableMicroUsd,160000);
  assert.equal(result.item.digest.length,71);
  assert.equal(f.oldBinding.launch.deadline,1789589626);
});

test('configuration renewal is explicit and preserves the renewed hash throughout routing',()=>{
  const f=fixture(),renewed='sha256:'+'a'.repeat(64);
  f.nextProfile.configurationHash=renewed;
  const result=planResearchFastPathRouting(f.oldProfile,f.oldBinding,f.nextProfile,versions,window,true);
  assert.equal(result.binding.launch.configurationHash,renewed);
  assert.equal(result.binding.dispatcher.observer.configurationHash,renewed);
  assert.equal(result.profile.configurationHash,renewed);
});

for(const issue of ['expired window','oversized window','old rate','foreign dispatcher','changed configuration','changed historical price']){
  test(`new route rejects ${issue}`,()=>{
    const f=fixture(),v={...versions},w={...window};
    if(issue==='expired window')w.deadline=w.now;
    if(issue==='oversized window')w.deadline=w.now+57601;
    if(issue==='old rate')w.rateExpiry=w.deadline-1;
    if(issue==='foreign dispatcher')v.dispatcher=v.dispatcher.replace(account,'2'.repeat(12));
    if(issue==='changed configuration')f.nextProfile.configurationHash='sha256:'+'a'.repeat(64);
    if(issue==='changed historical price')f.oldBinding.launch.microUsdPerRequest=0;
    assert.throws(()=>planResearchFastPathRouting(f.oldProfile,f.oldBinding,f.nextProfile,v,w));
  });
}
