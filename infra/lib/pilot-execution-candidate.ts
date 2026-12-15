import {contentHash} from './cloud-worker-contract.js';import type {collectPilotExecution} from './pilot-execution-collector.js';
export function pilotExecutionCandidateFiles(campaign:string,configurationHash:string,collected:Awaited<ReturnType<typeof collectPilotExecution>>){
 const members=[...collected.members].sort((a,b)=>a.shard-b.shard);if(members.length!==2||members.some((m,i)=>m.shard!==i))throw Error('two pilot shards required');
 const files:{path:string;bytes:Buffer}[]=[];const unitIds=new Set<string>();
 for(const path of ['primary/series-plan.json','ablations/series-plan.json']){
  const a=members[0].files.get(path),b=members[1].files.get(path);if(!a||!b||contentHash(a)!==contentHash(b))throw Error('pilot shard plans differ');
 }
 for(const member of members){const path=`shards/pilot-shard-${member.shard}-results.json`,data=member.files.get(path);if(!data)throw Error('pilot shard result absent');
  const rows=JSON.parse(Buffer.from(data).toString('utf8'));for(const row of rows){if(unitIds.has(row.unit_id))throw Error('duplicate pilot unit across shards');unitIds.add(row.unit_id);}
  files.push({path:`results/pilot-shard-${member.shard}-results.json`,bytes:Buffer.from(data)});}
 for(const [path,data] of members[0].files)if(!path.startsWith('shards/pilot-shard-')||!path.endsWith('-results.json'))
  files.push({path:`prepared/${path}`,bytes:Buffer.from(data)});
 if(unitIds.size!==88)throw Error('pilot aggregate unit inventory mismatch');
 files.push({path:'execution-attempts.json',bytes:Buffer.from(JSON.stringify({schema_version:'2.0.0',stage:'execution',experiment_id:campaign,configuration_hash:configurationHash,members:collected.members.map(m=>({attempt:m.attempt,taskArn:m.taskArn,inputDigest:m.inputDigest,claimDigest:m.claimDigest}))}))},
  {path:'manifest.json',bytes:Buffer.from(JSON.stringify({schema_version:'pilot-execution-aggregate.1',stage:'execution',experiment_id:campaign,configuration_hash:configurationHash,profile_hash:collected.profileHash,shards:2,units:88,complete:true,host_acceptance_required:true}))},
  {path:'pilot-execution-index.json',bytes:Buffer.from(JSON.stringify({schema_version:'pilot-execution-index.1',profile_hash:collected.profileHash,prepared_from_shard:0,shards:members.map(m=>({shard:m.shard,envelope_hash:m.envelope.envelopeHash,unit_results:`results/pilot-shard-${m.shard}-results.json`}))}))});
 if(files.reduce((n,f)=>n+f.bytes.length,0)>100000000)throw Error('pilot aggregate publication exceeds bound');
 return files.map(f=>({...f,sha256:contentHash(f.bytes)}));
}
