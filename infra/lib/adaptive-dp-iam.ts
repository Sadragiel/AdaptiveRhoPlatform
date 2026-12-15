import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';

/** Reproduce Program.cs's ordinal DLL inventory hash from the manifest read
 * from a verified copy of the exact worker image. The entry DLL pin remains a
 * separate assertion. */
export function adaptiveWorkerEvidenceHashes(evidence:unknown,runtime:Pick<AdaptiveTaskRuntime,'imageDigest'|'workerDllSha256'>){
 const {schemaVersion,imageDigest,runtimeManifestSha256,manifest}=evidence as any;
 assert.deepEqual(Object.keys(evidence as object).sort(),['imageDigest','manifest','runtimeManifestSha256','schemaVersion']);
 assert.equal(schemaVersion,'14B.adaptive-dp-assembly-evidence.1');
 assert.equal(imageDigest,runtime.imageDigest,'DP evidence belongs to a different worker image');
 assert.deepEqual(Object.keys(manifest).sort(),['pins','schemaVersion']);
 assert.equal(manifest.schemaVersion,'14B.adaptive-worker-runtime.1');
 assert.equal(contentHash(Buffer.from(JSON.stringify(manifest))),runtimeManifestSha256,'DP runtime manifest hash mismatch');
 assert.equal(manifest.pins['AdaptiveRho.Worker.dll'],runtime.workerDllSha256,'DP evidence worker DLL drift');
 const inventory=Object.keys(manifest.pins).sort().map(name=>{
  assert.match(name,/^[A-Za-z0-9_.-]+\.(?:dll|deps\.json|runtimeconfig\.json)$/);
  const pin=manifest.pins[name];assert.equal(pin.length,71);assert.match(pin,/^sha256:[a-f0-9]{64}$/);
  return [name,pin] as const;
 });
 const names=inventory.map(([name])=>name).filter(name=>name.endsWith('.dll'));
 assert(names.includes('AdaptiveRho.Worker.dll')&&names.includes('AdaptiveRho.Parallel.dll')&&names.length<=256);
 const lines=names.map(name=>{
  assert.match(name,/^[A-Za-z0-9_.-]+\.dll$/);
  const pin=manifest.pins[name];assert.equal(pin.length,71);assert.match(pin,/^sha256:[a-f0-9]{64}$/);
  return name+':'+pin.slice(7);
 });
 return {
  assemblyHash:contentHash(Buffer.from(lines.join('\n'))),
  runtimeInventoryHash:contentHash(Buffer.from(JSON.stringify(Object.fromEntries(inventory)))),
 };
}

export function adaptiveDpAssemblyHash(evidence:unknown,runtime:Pick<AdaptiveTaskRuntime,'imageDigest'|'workerDllSha256'>):string{
 return adaptiveWorkerEvidenceHashes(evidence,runtime).assemblyHash;
}

/** Matches DynamoStorageScope.Create for adaptive workers ONLY. Never as-* or
 * whole-table access: prefix is fixed before upstream selection runs. */
export function adaptiveDpIam(account:string,campaign:string,codeRevision:string,assemblyHash:string){
 if(!/^[0-9]{12}$/.test(account)||account.length!==12||
  !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(campaign)||/[\r\n]/.test(campaign)||
  !/^[a-f0-9]{40}$/.test(codeRevision)||codeRevision.length!==40||
  !/^[a-f0-9]{64}$/.test(assemblyHash)||assemblyHash.length!==64)throw Error('invalid adaptive DP IAM scope');
 return {Sid:'AdaptiveCampaignPointsOnly',Effect:'Allow',Action:['dynamodb:GetItem','dynamodb:PutItem'],
  Resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-distinguished-points`,
  Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'},Null:{'dynamodb:LeadingKeys':'false'},
   'ForAllValues:StringLike':{'dynamodb:LeadingKeys':[`adaptive-dp-14B.1|${campaign}|*|dp-shared-14A.1|${codeRevision}|${assemblyHash}`]}}};
}
