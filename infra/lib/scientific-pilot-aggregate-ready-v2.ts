import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseStageArtifactV2,type StageArtifactV2} from './scientific-work-contract-v2.js';

export const pilotExecutionAggregateReadyKeyV2=(campaign:string)=>({
 pk:'SCIENTIFIC_CAMPAIGN#'+campaign,sk:'AGGREGATE_READY#execution'
});
const version='14B.pilot-execution-aggregate-ready.1';

/** Write-once receipt consumed only by the guarded pilot execution observer. */
export function pilotExecutionAggregateReadyV2(artifact:StageArtifactV2,campaign:string,configurationHash:string){
 const exact=parseStageArtifactV2(artifact,campaign,configurationHash,'execution');
 const canonical=JSON.stringify({version,artifact:exact});
 return {version,canonical,digest:contentHash(Buffer.from(canonical))};
}

export function readPilotExecutionAggregateReadyV2(row:unknown,campaign:string,configurationHash:string){
 assert(row&&typeof row==='object'&&!Array.isArray(row),'bad pilot aggregate ready record');
 const r=row as {pk:string;sk:string;version:string;canonical:string;digest:string;input_hash:string;grant_hash:string};
 const key=pilotExecutionAggregateReadyKeyV2(campaign);
 assert.deepEqual(Object.keys(r).sort(),['canonical','digest','grant_hash','input_hash','pk','sk','version']);
 assert.equal(r.pk,key.pk);assert.equal(r.sk,key.sk);assert.equal(r.version,version);
 assert.match(r.grant_hash,/^sha256:[0-9a-f]{64}$/);assert.match(r.input_hash,/^sha256:[0-9a-f]{64}$/);
 assert(typeof r.canonical==='string'&&Buffer.byteLength(r.canonical)<=4096);
 const artifact=parseStageArtifactV2(JSON.parse(r.canonical).artifact,campaign,configurationHash,'execution');
 const expected=pilotExecutionAggregateReadyV2(artifact,campaign,configurationHash);
 assert.equal(r.canonical,expected.canonical);assert.equal(r.digest,expected.digest);
 return artifact;
}
