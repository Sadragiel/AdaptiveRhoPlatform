import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {AdaptiveLaunchEnvelope} from '../lib/adaptive-launch-coordinator.js';
import {parseStageManifestV2} from '../lib/scientific-stage-inputs-v2.js';
import {inspectAdaptiveOperatorTerminal} from '../scripts/support/adaptive-operator-terminal.js';
import {completionFixture} from './fixtures/adaptive-completion.js';
import {h} from './fixtures/adaptive-result.js';

const row=(version:string,value:unknown)=>{
 const canonical=JSON.stringify(value);
 return {version,canonical,digest:contentHash(Buffer.from(canonical))};
};
async function terminalFixture(){
 const f=await completionFixture();
 const b={...f.binding,executionEnvironment:'aws'};
 const account=b.workflowExecutionArn.split(':')[4];
 const workflow=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-adaptive-controller:42`;
 const controller=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-adaptive-controller:${b.adaptiveCampaign}`;
 const envelope={profile:{parentCampaign:b.parentCampaign,adaptiveCampaign:b.adaptiveCampaign,runtime:f.x.scope.runtime},
  configurationHash:b.configurationHash,parentWorkflowExecutionArn:b.workflowExecutionArn,controllerWorkflowArn:workflow,
  controllerWorkflowHash:h('3'),producerImageDigest:b.producerImageDigest} as AdaptiveLaunchEnvelope;
 const read=async(stage:'execution'|'reduction')=>{
  const ref=f.pair[stage],ancestors=stage==='reduction'?[...f.x.refs,f.pair.execution]:f.x.refs;
  const manifest=parseStageManifestV2(await f.publication.read(ref.key,ref.version_id),ref,b.producerImageDigest,ancestors);
  const file=manifest.files[0];
  return f.publication.read(file.key,file.version_id);
 };
 const payloads={execution:await read('execution'),reduction:await read('reduction')};
 const binding=row(b.schemaVersion,b),session=row('14B.adaptive-store.1',f.x.state);
 const completion=row('14B.adaptive-stage-pair.1',{schemaVersion:'14B.adaptive-stage-pair.1',bindingHash:binding.digest,
  executionHash:contentHash(payloads.execution),reductionHash:contentHash(payloads.reduction),sessionHash:session.digest,pair:f.pair});
 const callbackOutput=JSON.stringify({schemaVersion:'14B.adaptive-completion.1',experimentId:b.parentCampaign,
  configurationHash:b.configurationHash,execution:f.pair.execution,reduction:f.pair.reduction,completionHash:completion.digest});
 const callback=row('14B.scientific-callback.2',{protocol:'14B.adaptive-stage-pair.1',completionHash:completion.digest,
  inputDigest:b.inputDigest,workflowExecutionArn:b.workflowExecutionArn,outputHash:contentHash(Buffer.from(callbackOutput))});
 const start=row('14B.adaptive-controller-start.1',{schemaVersion:'14B.adaptive-controller-start.1',workflowArn:workflow,
  executionArn:controller,definitionHash:envelope.controllerWorkflowHash,parentInputDigest:b.inputDigest});
 const ack=row('14B.adaptive-controller-start-ack.1',{schemaVersion:'14B.adaptive-controller-start-ack.1',
  executionArn:controller,startHash:start.digest});
 const refs=[...f.x.refs,f.pair.execution,f.pair.reduction];
 return {envelope,executionArn:b.workflowExecutionArn,configurationHash:b.configurationHash,deadline:b.deadline,refs,payloads,
  parentDigest:b.parentDigest,parentRevision:b.parentRevision,rows:{binding,completion,session,callback,start,ack},
  output:JSON.stringify({experiment_id:b.parentCampaign,configuration_hash:b.configurationHash,results:Object.fromEntries(refs.map(ref=>[ref.stage,ref]))}),
  statesExited:['DispatchExecution','VerifyAdaptivePair'],
  controllers:[{name:b.adaptiveCampaign,executionArn:controller,stateMachineVersionArn:workflow,status:'SUCCEEDED'}]};
}

test('terminal verifier ties exact immutable manifests to an adaptive callback and stopped child workers',async()=>{
 const evidence=inspectAdaptiveOperatorTerminal(await terminalFixture());
 assert.equal(evidence.callbackCount,1);
 assert.equal(evidence.tasks.length,1);
 assert.equal(evidence.tasks[0].outcome,'completed');
});

test('terminal verifier rejects a different payload, duplicate callback, failed child or wrong revision',async()=>{
 const cases=[
  (x:Awaited<ReturnType<typeof terminalFixture>>)=>{x.payloads.reduction=Buffer.from('{}');},
  (x:Awaited<ReturnType<typeof terminalFixture>>)=>{x.statesExited.unshift('DispatchExecution');},
  (x:Awaited<ReturnType<typeof terminalFixture>>)=>{x.controllers[0].status='FAILED';},
  (x:Awaited<ReturnType<typeof terminalFixture>>)=>{x.parentRevision++;},
 ];
 for(const corrupt of cases){
  const input=await terminalFixture();corrupt(input);
  assert.throws(()=>inspectAdaptiveOperatorTerminal(input));
 }
});
