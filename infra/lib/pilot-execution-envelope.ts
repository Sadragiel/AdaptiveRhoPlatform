import {contentHash} from './cloud-worker-contract.js';
import {scientificWorkKeyV2} from './scientific-work-contract-v2.js';
export interface PilotExecutionIdentity {campaign:string;configurationHash:string;attempt:string;taskArn:string;shard:0|1}
export interface PilotExecutionFile {path:string;key:string;version_id:string;sha256:string;bytes:number}
const hash=/^sha256:[a-f0-9]{64}$/;
const task=/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/;
export function pilotExecutionShardObjectKey(identity:Pick<PilotExecutionIdentity,'campaign'|'configurationHash'|'shard'>,sha256:string){
 if(!hash.test(sha256)||![0,1].includes(identity.shard))throw Error('invalid pilot shard object');
 return `${scientificWorkKeyV2(identity.campaign,identity.configurationHash,'execution')}/objects/shard-${identity.shard}/${sha256.slice(7)}`;
}
export function encodePilotExecutionEnvelope(identity:PilotExecutionIdentity,profileHash:string,settingsHash:string,files:readonly PilotExecutionFile[],scopedFiles=false){
 const value={schema_version:scopedFiles?'pilot-execution-envelope.2':'pilot-execution-envelope.1',...identity,
  profile_hash:profileHash,settings_sha256:settingsHash,files};
 const bytes=Buffer.from(JSON.stringify(value));decodePilotExecutionEnvelope(bytes,identity,scopedFiles);return bytes;
}
export function decodePilotExecutionEnvelope(bytes:Uint8Array,identity:PilotExecutionIdentity,requireScopedFiles=false){
 if(bytes.length<1||bytes.length>2*1024*1024||!task.test(identity.taskArn)||![0,1].includes(identity.shard))throw Error('invalid pilot execution identity');
 const v=JSON.parse(Buffer.from(bytes).toString('utf8'));
 if(!v||Object.keys(v).sort().join(',')!==['schema_version','campaign','configurationHash','attempt','taskArn','shard','profile_hash','settings_sha256','files'].sort().join(',')||
  !(requireScopedFiles?['pilot-execution-envelope.2']:['pilot-execution-envelope.1','pilot-execution-envelope.2']).includes(v.schema_version)
  ||v.campaign!==identity.campaign||v.configurationHash!==identity.configurationHash||v.attempt!==identity.attempt||v.taskArn!==identity.taskArn||v.shard!==identity.shard||
  !hash.test(v.configurationHash)||!hash.test(v.profile_hash)||!hash.test(v.settings_sha256)||!Array.isArray(v.files)||!v.files.length||v.files.length>4096)throw Error('pilot execution envelope mismatch');
 let total=0;const paths=new Set<string>();
 for(const f of v.files){
  if(!f||Object.keys(f).sort().join(',')!=='bytes,key,path,sha256,version_id'||typeof f.path!=='string'
   ||!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(f.path)||paths.has(f.path)||typeof f.version_id!=='string'
   ||!f.version_id||f.version_id==='null'||!hash.test(f.sha256)||!Number.isSafeInteger(f.bytes)||f.bytes<0||(total+=f.bytes)>128*1024*1024)
   throw Error('invalid pilot execution file');
  const expected=v.schema_version==='pilot-execution-envelope.2'?pilotExecutionShardObjectKey(identity,f.sha256)
   :`${scientificWorkKeyV2(identity.campaign,identity.configurationHash,'execution')}/objects/${f.sha256.slice(7)}`;
  if(f.key!==expected)throw Error('invalid pilot execution file key');
  paths.add(f.path);
 }
 return Object.freeze({...v,files:Object.freeze(v.files.map((f:any)=>Object.freeze({...f}))),envelopeHash:contentHash(bytes)});
}
