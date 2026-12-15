/** Entire coordinator uses actual C# and existing adapters; money, AWS and clocks
 * are synthetic. Trusted evidence verifier is intentionally a LOCAL fake. */
import {startFixture} from './adaptive-start.js';
import {encode,hash,signal} from './adaptive-admission.js';
import {adaptiveParentRegistrationIdentityHash,boundAdaptiveLaunch,type AdaptiveLaunchEnvelope,type AdaptiveLaunchPorts} from '../../lib/adaptive-launch-coordinator.js';
export async function launchFixture(){
 const f=await startFixture(),a=f.f,s=a.input.specification,b=a.binding;
 f.rows.clear();for(const r of a.rows)f.rows.set(encode([r.pk,r.sk]),structuredClone(r));
 const envelope:AdaptiveLaunchEnvelope={schemaVersion:'14B.adaptive-launch-envelope.1',profile:{schemaVersion:'14B.adaptive-registry-profile.1',parentCampaign:b.parentCampaign,
  adaptiveCampaign:b.adaptiveCampaign,runtime:s.runtime,runtimeInventoryHash:s.runtimeInventoryHash,validatorSourceHash:s.validatorSourceHash,executionEnvironment:'local-simulation',
  controller:s.controller,gateway:s.gateway,watchdog:{functionVersion:s.watchdog.functionVersion}},configurationHash:b.configurationHash,parentRegistrationIdentityHash:adaptiveParentRegistrationIdentityHash(a.f.snapshot.registration),
  producerImageDigest:b.producerImageDigest,parentWorkflowExecutionArn:b.workflowExecutionArn,invokerArn:f.review.invokerArn,controllerWorkflowArn:f.review.workflowArn,
  controllerWorkflowHash:f.review.workflowDefinitionHash,completionFunctionArn:f.loaded.package.completionFunctionArn,completionTimeoutSeconds:120,
  specification:s,options:a.input.options,budget:a.budget,financial:{evidenceHash:a.review.financialEvidenceHash,serviceBoundsHash:f.review.serviceBoundsHash,
   observedAt:a.review.observedAt,expiresAt:a.review.expiresAt,observedAccountCostMicroUsd:0,parentReservedMicroUsd:a.review.parentReservedMicroUsd,maximumAdditionalMicroUsd:a.review.maximumAdditionalMicroUsd}},
  context={...f.context,functionVersion:'1'},event={work:JSON.parse(f.body),executionArn:b.workflowExecutionArn,enteredTime:new Date(a.now*1000).toISOString()},
  counts={evidence:0,sleeps:0,phases:[] as string[]},ports:AdaptiveLaunchPorts={db:f.client,table:'synthetic',parent:a.f.ports,processor:a.f.processor,registry:f.registry,transport:f.transport,
   verifyEvidence:async()=>{counts.evidence++;},sleep:async(ms,sig)=>{sig.throwIfAborted();counts.sleeps++;f.effects.now+=ms/1000;
    const grant=f.get(a.ak,'GRANT');f.rows.set(encode(['WATCHDOG','HEALTH']),{pk:'WATCHDOG',sk:'HEALTH',last_success:f.effects.now,adaptive_last_success:f.effects.now,
     adaptive_version:'14B.adaptive-watchdog.1',adaptive_scope_hash:grant.watchdog_scope_hash});},diagnosticPhase:phase=>{counts.phases.push(phase);}},
  run=()=>boundAdaptiveLaunch(encode(envelope),hash(envelope),ports,()=>f.effects.now)(event,context,signal);
 return{f,a,envelope,context,event,counts,ports,run};
}
