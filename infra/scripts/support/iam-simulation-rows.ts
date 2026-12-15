import assert from 'node:assert/strict';

/** Multi-resource IAM simulations aggregate missing context at the action
 * level. Do not attribute another resource's missing context to an allowed
 * resource. ResourceSpecificResults are authoritative for each evaluated pair.
 * Simulation is advisory; it never replaces a real readback or grants rights. */
export function inspectIamSimulationRows(response:any,actions:string[],resources:string[]){
 assert(!response.IsTruncated,'truncated permission simulation');
 assert(Array.isArray(response.EvaluationResults),'missing simulation results');
 const rows:{action:string;resource:string;decision:string;missing:string[]}[]=response.EvaluationResults.flatMap((e:any)=>
  e.ResourceSpecificResults?.length?e.ResourceSpecificResults.map((r:any)=>({
   action:e.EvalActionName,resource:r.EvalResourceName,decision:r.EvalResourceDecision,missing:r.MissingContextValues??[],
  })):[{action:e.EvalActionName,resource:e.EvalResourceName,decision:e.EvalDecision,missing:e.MissingContextValues??[]}]);
 const pairs=new Set(actions.flatMap(a=>resources.map(r=>a+'\n'+r)));
 assert.equal(pairs.size,actions.length*resources.length,'duplicate requested pairs');
 assert.equal(rows.length,pairs.size,'incomplete simulation');
 for(const row of rows){
  assert(['allowed','implicitDeny','explicitDeny'].includes(row.decision));
  assert(Array.isArray(row.missing)&&row.missing.every(k=>typeof k==='string'));
  assert(pairs.delete(row.action+'\n'+row.resource),'unexpected or duplicate result');
 }
 assert.equal(pairs.size,0);
 return rows;
}
