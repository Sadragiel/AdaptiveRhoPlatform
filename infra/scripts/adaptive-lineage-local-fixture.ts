/** LOCAL QA ports only. Saved validated bytes are real; parent metadata and
 * accepted-version store are explicitly synthetic, not AWS acceptance proof. */
import {readFile} from 'node:fs/promises';
import {resolve,relative,isAbsolute,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {ScientificInputPortsV2} from '../lib/scientific-stage-inputs-v2.js';
export function localEvidencePath(value:string){const base=resolve(__dirname,'../../artifacts/step14b'),path=resolve(value),rel=relative(base,path);if(!rel||rel.startsWith('..')||isAbsolute(rel))throw Error('local evidence path required');return path;}
export async function loadLocalLineageFixture(path:string,parent?:any){
 const raw=await readFile(localEvidencePath(path)),f=JSON.parse(raw.toString());
 if(f.schemaVersion!=='LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1'||f.cloud!==false||f.parentStoreSimulated!==true||f.verdicts?.length!==4)throw Error('invalid lineage QA fixture');
 const canonical=JSON.stringify({kind:'SYNTHETIC_PARENT',campaign:f.campaign,deadline:Math.floor(Date.now()/1000)+3600});
 const snapshot=parent??{registration:{campaignId:f.campaign,configurationHash:f.configurationHash,
  envelope:{stages:Object.fromEntries(Object.entries(f.images).map(([s,imageDigest])=>[s,{imageDigest}]))}},
  state:{cancelled:false,deadline:JSON.parse(canonical).deadline},revision:4,canonical,digest:contentHash(Buffer.from(canonical))};
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:f.campaign,configuration_hash:f.configurationHash,dependencies:f.refs,callback_token_hash:'sha256:'+'0'.repeat(64)});
 const ports:ScientificInputPortsV2={campaign:{inspect:async()=>structuredClone(snapshot)},completed:async(id,stage)=>{if(id!==f.campaign)throw Error('foreign parent');return structuredClone(f.refs.find((r:any)=>r.stage===stage));},
  read:async(key,version)=>{const b=f.objects[JSON.stringify([key,version])];if(typeof b!=='string')throw Error('missing exact fixture version');return Buffer.from(b,'base64');}};
 return {f,body,ports,snapshot,rawHash:contentHash(raw)};
}
