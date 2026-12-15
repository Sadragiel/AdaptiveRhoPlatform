import type {collectScientificExecutionV2} from './scientific-execution-collector-v2.js';
/** Formatting only, after the independent ECS/dispatch/report collector. This is
 * NOT mathematical acceptance. Finalizer's validator must still check equations,
 * accepted ancestry and exact membership before callback/completion. */
export function executionCandidateFilesV2(campaignId:string,configurationHash:string,collected:Awaited<ReturnType<typeof collectScientificExecutionV2>>){
 const members=[...collected.members].sort((a,b)=>a.output.lineage.partition_index-b.output.lineage.partition_index);
 if(members.length!==2||members.some((m,i)=>m.output.lineage.partition_index!==i||m.output.lineage.partition_count!==2||m.output.lineage.experiment_id!==campaignId||m.output.lineage.configuration_hash!==configurationHash))throw Error('invalid aggregate members');
 const solvers=members.map(m=>{
  const bundle=JSON.parse(Buffer.from(m.output.result).toString('utf8')),encoded=bundle?.files?.['result.json']?.base64;
  if(typeof encoded!=='string'||Buffer.from(encoded,'base64').toString('base64')!==encoded)throw Error('invalid solver bundle');
  const solver=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));if(typeof solver?.verified!=='boolean')throw Error('invalid solver result');return solver;
 });
 const files=members.flatMap((m,i)=>[{path:`partition-${i}.json`,bytes:Buffer.from(m.output.result)},{path:`partition-${i}-lineage.json`,bytes:Buffer.from(JSON.stringify(m.output.lineage))}]);
 files.push({path:'execution-attempts.json',bytes:Buffer.from(JSON.stringify({schema_version:'2.0.0',stage:'execution',experiment_id:campaignId,configuration_hash:configurationHash,
  // Receipt order MUST be original reservation order, not sorted partition order.
  members:collected.members.map(({attempt,taskArn,inputDigest,claimDigest})=>({attempt,taskArn,inputDigest,claimDigest}))}))},
  {path:'manifest.json',bytes:Buffer.from(JSON.stringify({schema_version:'2.0.0',kind:'cloud-two-process-smoke',partition_count:2}))},
  {path:'result.json',bytes:Buffer.from(JSON.stringify({schema_version:'2.0.0',verified:solvers.some(s=>s.verified===true),experiment_id:campaignId,configuration_hash:configurationHash,walk_configuration_hash:members[0].output.lineage.walk_configuration_hash,solver_results:solvers,aws_executed:true}))});
 if(files.reduce((n,f)=>n+f.bytes.length,0)>100000000)throw Error('aggregate exceeds publication bound');
 return files;
}
