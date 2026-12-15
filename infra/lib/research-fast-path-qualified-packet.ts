import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseResearchFastPathCampaignContext,type ResearchFastPathCampaignContext} from './research-fast-path-campaign-context.js';

const hashPattern=/^sha256:[a-f0-9]{64}$/;
const relativePattern=/^(?![A-Za-z]:)(?![\\/])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))[^\r\n]+$/;
const phases=['materialize','validator','finalizer','companion','registered-hosts','remaining-workflows','parent','routing','operator','verify'] as const;
const adaptivePhases=['materialize','adaptive-core','adaptive-launch','validator','finalizer','companion','registered-hosts','remaining-workflows','parent','routing','operator','verify'] as const;

/** Select the immutable adaptive-host image that the target packet must
 * deploy. A repair may replace the source capsule image, but only through an
 * explicit digest-pinned input that becomes part of the packet hash. */
export function resolveAdaptivePlatformImageDigest(source:string,override?:string):string{
  assert.match(source,hashPattern,'source adaptive platform image digest');
  if(override===undefined||override==='')return source;
  assert.match(override,hashPattern,'target adaptive platform image digest');
  return override;
}

/** Evidence for files installed in the exact target adaptive-host image.
 * Historical capsules are provenance only and must never supply these values. */
export function qualifiedAdaptiveHostEvidence(packet:ResearchFastPathQualifiedPacket){
  assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3','target adaptive host evidence requires packet v3');
  assert(packet.adaptive,'adaptive packet required');
  assert.match(packet.adaptive.hostCodeHash!,hashPattern);assert.match(packet.adaptive.hostRuntimeManifestHash!,hashPattern);
  return Object.freeze({hostCodeHash:packet.adaptive.hostCodeHash!,hostRuntimeManifestHash:packet.adaptive.hostRuntimeManifestHash!});
}

export interface QualifiedArtifactReference {path:string;sha256:string}
export interface ResearchFastPathQualifiedPacket {
  schemaVersion:'research-fast-path.qualified-e2e-packet.1'|'research-fast-path.qualified-e2e-packet.2'|'research-fast-path.qualified-e2e-packet.3';
  context:ResearchFastPathCampaignContext;
  contextSha256:string;
  artifacts:{
    launchPlan:QualifiedArtifactReference;
    validatorScope:QualifiedArtifactReference;
    validatorImageManifest:QualifiedArtifactReference;
    finalizerZip:QualifiedArtifactReference;
    routing:QualifiedArtifactReference;
    iamMatrix:QualifiedArtifactReference;
    adaptiveSourceCapsule?:QualifiedArtifactReference;
  };
  workflowInput:{experiment_id:string;configuration_hash:string};
  execution:{
    runner:'infra/scripts/run-research-fast-path-qualified-e2e.ts';
    phases:typeof phases|typeof adaptivePhases;
    ecrPublicationsMaximum:1;
    finalizerZipPublicationsMaximum:1;
    cloudFormationWritesMaximum:18;
    operatorMutationsMaximum:4;
    routingMutationsMaximum:1;
    parentWorkflowStarts:1;
    automaticRetries:false;
  };
  sourceReceipt:{campaignId:string;evidenceSha256:string;routing:QualifiedArtifactReference;operatorPacket:QualifiedArtifactReference};
  adaptive?:{sourceParentCampaign:string;sourceAdaptiveCampaign:string;targetAdaptiveCampaign:string;platformImageDigest:string;watchdogImageDigest:string;month:string;
    hostCodeHash?:string;hostRuntimeManifestHash?:string;workerRenewal?:QualifiedArtifactReference;workerAssemblyEvidence?:QualifiedArtifactReference;
    cycleCostReview?:QualifiedArtifactReference};
}

function exact(value:Record<string,unknown>,keys:string[],label:string){
  assert.deepEqual(Object.keys(value).sort(),[...keys].sort(),`${label} fields`);
}
function artifact(value:QualifiedArtifactReference,label:string){
  exact(value as unknown as Record<string,unknown>,['path','sha256'],label);
  assert.match(value.path,relativePattern,`${label} path`);assert.match(value.sha256,hashPattern,`${label} hash`);
}

/** Closed packet contract for every new technical E2E. Historical recovery
 * modes are intentionally not representable. Runtime code must load identity
 * from this packet before constructing any AWS adapter. */
export function parseResearchFastPathQualifiedPacket(value:unknown):ResearchFastPathQualifiedPacket{
  const packet=structuredClone(value) as ResearchFastPathQualifiedPacket;
  assert(packet&&typeof packet==='object'&&!Array.isArray(packet));
  const adaptive=packet.schemaVersion==='research-fast-path.qualified-e2e-packet.2'||packet.schemaVersion==='research-fast-path.qualified-e2e-packet.3';
  const targetHostEvidence=packet.schemaVersion==='research-fast-path.qualified-e2e-packet.3';
  exact(packet as unknown as Record<string,unknown>,adaptive?['schemaVersion','context','contextSha256','artifacts','workflowInput','execution','sourceReceipt','adaptive']:['schemaVersion','context','contextSha256','artifacts','workflowInput','execution','sourceReceipt'],'packet');
  assert(['research-fast-path.qualified-e2e-packet.1','research-fast-path.qualified-e2e-packet.2','research-fast-path.qualified-e2e-packet.3'].includes(packet.schemaVersion));
  packet.context=parseResearchFastPathCampaignContext(packet.context);
  assert.match(packet.contextSha256,hashPattern);assert.equal(packet.contextSha256,contentHash(Buffer.from(JSON.stringify(packet.context)+'\n')));
  exact(packet.artifacts as unknown as Record<string,unknown>,adaptive?['launchPlan','validatorScope','validatorImageManifest','finalizerZip','routing','iamMatrix','adaptiveSourceCapsule']:['launchPlan','validatorScope','validatorImageManifest','finalizerZip','routing','iamMatrix'],'artifacts');
  for(const [name,reference] of Object.entries(packet.artifacts))artifact(reference,name);
  exact(packet.workflowInput as unknown as Record<string,unknown>,['experiment_id','configuration_hash'],'workflow input');
  assert.equal(packet.workflowInput.experiment_id,packet.context.campaignId);
  assert.equal(packet.workflowInput.configuration_hash,packet.context.configurationHash);
  exact(packet.execution as unknown as Record<string,unknown>,['runner','phases','ecrPublicationsMaximum','finalizerZipPublicationsMaximum','cloudFormationWritesMaximum','operatorMutationsMaximum','routingMutationsMaximum','parentWorkflowStarts','automaticRetries'],'execution');
  assert.equal(packet.execution.runner,'infra/scripts/run-research-fast-path-qualified-e2e.ts');
  assert.deepEqual(packet.execution.phases,adaptive?[...adaptivePhases]:[...phases]);assert.equal(packet.execution.ecrPublicationsMaximum,1);assert.equal(packet.execution.cloudFormationWritesMaximum,adaptive?24:18);
  assert.equal(packet.execution.finalizerZipPublicationsMaximum,1);
  assert.equal(packet.execution.operatorMutationsMaximum,4);assert.equal(packet.execution.routingMutationsMaximum,1);
  assert.equal(packet.execution.parentWorkflowStarts,1);assert.equal(packet.execution.automaticRetries,false);
  exact(packet.sourceReceipt as unknown as Record<string,unknown>,['campaignId','evidenceSha256','routing','operatorPacket'],'source receipt');
  assert.match(packet.sourceReceipt.campaignId,/^v2-adaptive-(?:e2e|acceptance)-[A-Za-z0-9._-]+$/);
  assert.notEqual(packet.sourceReceipt.campaignId,packet.context.campaignId);assert.match(packet.sourceReceipt.evidenceSha256,hashPattern);
  artifact(packet.sourceReceipt.routing,'source routing');artifact(packet.sourceReceipt.operatorPacket,'source operator packet');
  if(adaptive){
    exact(packet.adaptive as unknown as Record<string,unknown>,targetHostEvidence?
      ['sourceParentCampaign','sourceAdaptiveCampaign','targetAdaptiveCampaign','platformImageDigest','watchdogImageDigest','month','hostCodeHash','hostRuntimeManifestHash',
       ...(packet.adaptive?.workerRenewal?['workerRenewal']:[]),...(packet.adaptive?.workerAssemblyEvidence?['workerAssemblyEvidence']:[]),
       ...(packet.adaptive?.cycleCostReview?['cycleCostReview']:[])]:
      ['sourceParentCampaign','sourceAdaptiveCampaign','targetAdaptiveCampaign','platformImageDigest','watchdogImageDigest','month'],'adaptive');
    assert.match(packet.adaptive!.sourceParentCampaign,/^v2-adaptive-(?:e2e|acceptance)-[A-Za-z0-9._-]+$/);
    assert.notEqual(packet.adaptive!.sourceParentCampaign,packet.context.campaignId);
    assert.match(packet.adaptive!.sourceAdaptiveCampaign,/^[A-Za-z0-9._-]+$/);assert.equal(packet.adaptive!.targetAdaptiveCampaign,packet.context.adaptiveCampaignId);
    assert.match(packet.adaptive!.platformImageDigest,hashPattern);assert.match(packet.adaptive!.watchdogImageDigest,hashPattern);assert.match(packet.adaptive!.month,/^\d{4}-(0[1-9]|1[0-2])$/);
    if(targetHostEvidence){assert.match(packet.adaptive!.hostCodeHash!,hashPattern,'target adaptive host code hash');assert.match(packet.adaptive!.hostRuntimeManifestHash!,hashPattern,'target adaptive host runtime manifest hash');}
    if(packet.adaptive!.workerRenewal)artifact(packet.adaptive!.workerRenewal,'adaptive worker renewal');
    if(packet.adaptive!.workerAssemblyEvidence)artifact(packet.adaptive!.workerAssemblyEvidence,'adaptive worker assembly evidence');
    if(packet.adaptive!.cycleCostReview)artifact(packet.adaptive!.cycleCostReview,'reviewed cycle costs');
  }
  return Object.freeze(packet);
}

