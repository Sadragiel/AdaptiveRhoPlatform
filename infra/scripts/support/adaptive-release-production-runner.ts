/** One production assembly for the reviewed adaptive release. Construction is
 * inert. AWS writes remain behind the exact approval record, phase protocol,
 * mutation-enabled session and durable journal; funding and workload starts
 * are outside this module. */
import assert from 'node:assert/strict';
import {bindAdaptiveReleaseApproval,bindAdaptiveReleaseAuxiliaryApproval,type AdaptiveReleaseApprovalManifest,type AdaptiveReleaseApprovalRecord} from '../../lib/adaptive-release-approval.js';
import {bindAdaptiveReleaseReadiness,type AdaptiveReleaseReadinessRecord} from '../../lib/adaptive-release-readiness.js';
import {progressAdaptiveReleaseGroup,type AdaptiveReleaseGroupPlan,type ExternalReleaseDependency,type HistoricalReleaseDependency} from '../../lib/adaptive-release-group.js';
import {adaptiveReleasePhases,releaseHash,type ReleaseInProgressAdoption,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseAuxiliaryPorts} from '../../lib/adaptive-release-auxiliary.js';
import type {AdaptiveReleaseAuxiliaryAdoption,AdaptiveReleaseAuxiliaryKind} from '../../lib/adaptive-release-auxiliary.js';
import {readAdaptiveReleaseBaseline} from './adaptive-release-baseline.js';
import {AdaptiveReleaseEvidenceJournal,AdaptiveReleaseFileJournal} from './adaptive-release-file-journal.js';
import {createAdaptiveReleaseGroupMaterializer} from './adaptive-release-group-materializer.js';
import {createAdaptiveReleaseMilestoneHook} from './adaptive-release-milestone-hook.js';
import {createAdaptiveReleasePermissionGate} from './adaptive-release-permission-gate.js';
import {readAdaptiveReleasePermissions} from './adaptive-release-permission-readback.js';
import {createAdaptiveReleaseProductionObserver,type AdaptiveReleaseProductionPins} from './adaptive-release-production-observer.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

type AuxiliaryRecipe={payloadHash:string;identityHash:string;ports:AdaptiveReleaseAuxiliaryPorts};
export interface AdaptiveReleaseProductionRun {
  account:string;mode:'prepare'|'execute'|'reconcile';group:AdaptiveReleaseGroupPlan;
  manifest:AdaptiveReleaseApprovalManifest;approval:AdaptiveReleaseApprovalRecord;readiness:AdaptiveReleaseReadinessRecord;
  pins:AdaptiveReleaseProductionPins;journalDirectory:string;inputDirectory:string;evidenceDirectory:string;
  maximumPolls:number;intervalMilliseconds:number;
  phases?:readonly ReleasePhase[];externalDependencies?:Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
  historicalDependencies?:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
  inProgressAdoptions?:Partial<Record<ReleasePhase,ReleaseInProgressAdoption>>;
  auxiliaryAdoptions?:Partial<Record<AdaptiveReleaseAuxiliaryKind,AdaptiveReleaseAuxiliaryAdoption>>;
}
export interface AdaptiveReleaseProductionDependencies {
  call:ReleaseAwsCall;now():number;wait(milliseconds:number):Promise<void>;
  plan(context:any):Promise<AuxiliaryRecipe>;launch(context:any):Promise<AuxiliaryRecipe>;routing(context:any):Promise<AuxiliaryRecipe>;
  progress(phase:ReleasePhase,status:string):Promise<void>;
}

export async function runAdaptiveReleaseProduction(raw:AdaptiveReleaseProductionRun,d:AdaptiveReleaseProductionDependencies){
  const {pins,...plain}=raw,input={...structuredClone(plain),pins};assert.match(input.account,/^\d{12}$/);assert.equal(typeof d.call,'function');
  const selected=input.phases?[...input.phases]:[...adaptiveReleasePhases],external=structuredClone(input.externalDependencies??{}),
    historical=structuredClone(input.historicalDependencies??{}),adoptions=structuredClone(input.inProgressAdoptions??{}),auxiliaryAdoptions=structuredClone(input.auxiliaryAdoptions??{}),invocationHash=releaseHash({group:input.group,selected,external,
      ...(input.historicalDependencies?{historical}:{}),...(input.inProgressAdoptions?{adoptions}:{}),...(input.auxiliaryAdoptions?{auxiliaryAdoptions}:{})});
  assert.equal(input.group.approvedInventoryHash,input.approval.manifestHash);
  const authorize=bindAdaptiveReleaseApproval(input.group,input.manifest,input.approval),
    authorizeAuxiliary=bindAdaptiveReleaseAuxiliaryApproval(input.group,input.manifest,input.approval),
    readiness=bindAdaptiveReleaseReadiness(input.readiness,invocationHash,input.approval,d.now),
    permissionGate=createAdaptiveReleasePermissionGate({account:input.account,expectedHash:input.manifest.permissionReadbackHash,call:d.call,now:d.now}),
    journal=new AdaptiveReleaseFileJournal(input.journalDirectory),evidence=new AdaptiveReleaseEvidenceJournal(input.evidenceDirectory),
    observer=createAdaptiveReleaseProductionObserver(input.pins,d.call),
    materialize=createAdaptiveReleaseGroupMaterializer({account:input.account,inputDirectory:input.inputDirectory,evidenceDirectory:input.evidenceDirectory},
      {call:d.call,now:d.now,permissions:permissionGate,save:(label,value)=>{evidence.save(label,value);},
        executionReadiness:async(value,stage)=>({...await readiness.execution(value,stage),scheduledWatchdogInvocationsApproved:true as const}),
        finalReadiness:readiness.final},observer),
    beforePhase=createAdaptiveReleaseMilestoneHook({journal,plan:d.plan,launch:d.launch,routing:d.routing,authorize:authorizeAuxiliary,adoptions:auxiliaryAdoptions});
  return progressAdaptiveReleaseGroup(input.group,journal,{now:d.now,materialize,authorize,wait:d.wait,progress:d.progress,beforePhase,
    verifyFinal:async context=>{
      const baseline=await readAdaptiveReleaseBaseline(d.call,input.account,d.now),permissions=await readAdaptiveReleasePermissions(input.account,d.call);
      assert.equal(permissions.hash,input.manifest.permissionReadbackHash,'live release policies changed before final proof');
      assert.deepEqual(Object.fromEntries(Object.entries(baseline.stacks).map(([name,value])=>[name,value.templateHash])),context.stackHashes,
        'final two-stack template state differs from receipt chain');
      return {at:d.now(),stackHashes:structuredClone(context.stackHashes),readbackHash:releaseHash(baseline),readinessHash:releaseHash(input.readiness)};
    }},{mode:input.mode,maximumPolls:input.maximumPolls,intervalMilliseconds:input.intervalMilliseconds,
      ...(input.phases?{phases:selected}:{}),...(input.externalDependencies?{externalDependencies:external}:{}),
      ...(input.historicalDependencies?{historicalDependencies:historical}:{}),...(input.inProgressAdoptions?{inProgressAdoptions:adoptions}:{}),
      ...(input.auxiliaryAdoptions?{auxiliaryAdoptions}:{}),requireAuxiliaryMilestones:true});
}
