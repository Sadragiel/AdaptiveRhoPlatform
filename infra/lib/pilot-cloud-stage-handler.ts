/** Bridge from the existing verified v2 campaign host to the pilot-only
 * subprocess adapter. It materializes no AWS data itself and grants no launch,
 * publication, acceptance, callback or accounting authority. */
import assert from 'node:assert/strict';
import {cp, lstat, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {pilotStageHandler,type PilotStageRuntime,type PilotStageBinding} from './pilot-stage-handler.js';

export interface PilotCloudCapsule {
  schema_version:'pilot-cloud-capsule.1'; experiment_id:string;
  profile:Record<string,unknown>; profile_hash:string;
  compiled_settings:{schema_version:'pilot-stage-settings.1';profile_hash:string;
    generation:Record<string,unknown>;evaluation:Record<string,unknown>;training:Record<string,unknown>;
    selections:Record<string,Record<string,unknown>>;execution:Record<string,unknown>;reduction:Record<string,unknown>};
}
const stages=['generation','evaluation','training','selection'] as const;
type CloudPilotStage=typeof stages[number];
const exact=(value:Record<string,unknown>,keys:string[])=>assert.deepEqual(Object.keys(value).sort(),[...keys].sort());
export function pilotCloudStageHandler(runtime:PilotStageRuntime,stage:CloudPilotStage){
  assert(stages.includes(stage));
  return async(workspace:string,signal:AbortSignal,configurationPath:string)=>{
    signal.throwIfAborted();
    const info=await lstat(configurationPath);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=262144);
    const bytes=await readFile(configurationPath);let capsule:PilotCloudCapsule;
    try{capsule=JSON.parse(bytes.toString('utf8'));}catch{throw Error('invalid pilot capsule JSON');}
    exact(capsule as unknown as Record<string,unknown>,['schema_version','experiment_id','profile','profile_hash','compiled_settings']);
    assert.equal(capsule.schema_version,'pilot-cloud-capsule.1');assert.match(capsule.experiment_id,/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    assert.match(capsule.profile_hash,/^sha256:[a-f0-9]{64}$/);assert.equal(capsule.compiled_settings.schema_version,'pilot-stage-settings.1');
    assert.equal(capsule.compiled_settings.profile_hash,capsule.profile_hash);
    exact(capsule.compiled_settings as unknown as Record<string,unknown>,['schema_version','profile_hash','generation','evaluation','training','selections','execution','reduction']);
    const rValues=(capsule.profile as any).r_values;
    assert(Array.isArray(rValues)&&rValues.length===1&&rValues[0]===8,'first pilot cloud route supports frozen r=8 profile only');
    const localStage=stage==='selection'?'selection-r8':stage;
    const stageSettings=stage==='selection'?capsule.compiled_settings.selections['8']:capsule.compiled_settings[stage];
    assert(stageSettings&&stageSettings.experiment_id===capsule.experiment_id);
    // A generation worker starts from an otherwise empty materialized workspace:
    // unlike downstream stages it has no dependency directory that would create
    // `artifacts/` as a side effect.  Create exactly that parent, then retain the
    // fail-closed `wx`/non-recursive semantics for the pilot payload itself.
    const artifacts=join(workspace,'artifacts');
    try{await mkdir(artifacts,{recursive:false});}
    catch(error:any){if(error?.code!=='EEXIST')throw error;const stat=await lstat(artifacts);assert(stat.isDirectory()&&!stat.isSymbolicLink());}
    const pilot=join(artifacts,'pilot');await mkdir(pilot,{recursive:false});
    const dependencyMap:Record<string,string>={generation:'generation',evaluation:'labels',training:'model'};
    const ancestors=stages.slice(0,stages.indexOf(stage));
    let copiedBytes=0;
    for(const ancestor of ancestors){
      if(ancestor==='selection')continue;
      const source=join(workspace,'artifacts',ancestor),destination=join(pilot,dependencyMap[ancestor]);
      const sourceInfo=await lstat(source);assert(sourceInfo.isDirectory()&&!sourceInfo.isSymbolicLink());
      await cp(source,destination,{recursive:true,errorOnExist:true,force:false,filter:async path=>{
        signal.throwIfAborted();const stat=await lstat(path);assert(!stat.isSymbolicLink());
        if(stat.isFile()){copiedBytes+=stat.size;assert(copiedBytes<=128*1024*1024,'pilot dependency copy exceeds bound');}
        return true;
      }});
    }
    const profileBytes=Buffer.from(JSON.stringify(capsule.profile));
    const settingsBytes=Buffer.from(JSON.stringify(stageSettings));
    const profilePath=join(pilot,'profile.json'),settingsPath=join(pilot,localStage+'-settings.json');
    await writeFile(profilePath,profileBytes,{flag:'wx',mode:0o400});await writeFile(settingsPath,settingsBytes,{flag:'wx',mode:0o400});
    const binding:PilotStageBinding={stage:localStage,experimentId:capsule.experiment_id,
      profileBytesSha256:contentHash(profileBytes),profileHash:capsule.profile_hash,settingsSha256:contentHash(settingsBytes)};
    const output=await pilotStageHandler(runtime,binding)(workspace,signal);
    signal.throwIfAborted();
    return {...output,capsuleSha256:contentHash(bytes),cloudAcceptanceRequired:true as const};
  };
}
